import { computed, inject, Service, signal } from '@angular/core';
import type { Auth, AuthCredential, User } from 'firebase/auth';
import { AccountService } from '../account/account.service';
import type { SyncedStore } from '../account/synced-store';
import { FirebaseService } from '../firebase/firebase.service';
import { PRACTICE_STORAGE_KEY } from '../practice/practice-score';
import { READING_STORAGE_KEY } from '../reading/reading.model';
import { SYSTEMS_STORAGE_KEY } from '../systems/systems.model';

type SignInProvider = 'google' | 'apple';

/** The Firebase credential from a native sheet, and the one-time code Apple needs to revoke the grant when the account is deleted. */
interface NativeSignIn {
	credential: AuthCredential;
	authorizationCode?: string;
}

/** What differs between the providers: how a guest links, how a user signs in, and how to get the credential for an account that is already in use. */
interface SignInFlow {
	link(guest: User): Promise<User>;
	signIn(): Promise<User>;
	credentialInUse(error: unknown): Promise<AuthCredential | null>;
}

/**
 * Firebase Auth. Everyone is signed in as a guest (an anonymous user) from the first visit, so progress is
 * saved from the start. Signing in with Google or Apple then turns the guest into that account.
 */
@Service()
export class AuthService {
	private readonly _firebase = inject(FirebaseService);
	private readonly _account = inject(AccountService);

	/**
	 * `undefined` until Firebase restores the session; `null` only when even a guest could not be signed in.
	 * The Firebase user is updated in place when a guest links a provider, so every set counts as a change.
	 */
	readonly user = signal<User | null | undefined>(undefined, { equal: () => false });
	/** A guest: signed in, but not with Google or Apple yet. */
	readonly isGuest = computed(() => this.user()?.isAnonymous === true);

	/** Apple's sheet exists on iOS only, and its web popup can't return to the Android app. */
	readonly hasApple = nativePlatform() !== 'android';

	/** The progress kept in this browser; each store adds itself. */
	readonly stores = new Set<Pick<SyncedStore<unknown, unknown>, 'flush' | 'close' | 'open' | 'forget'>>();

	private _ready: Promise<void> | null = null;

	/** Resolves with the current user once Firebase has checked the saved session, or created a guest. */
	async whenReady(): Promise<User | null> {
		this._ready ??= this._restore();
		await this._ready;
		return this.user() ?? null;
	}

	/**
	 * A guest links the Google account, keeping the same user and all its data. A Google account that is
	 * already in use (the user signed in before, maybe on another device) is signed in instead, and the
	 * guest's data is merged into it.
	 */
	async signInWithGoogle(): Promise<User> {
		const auth = await this._firebase.auth();
		if (!auth) throw new Error('Sign-in is only available in the browser.');

		const { GoogleAuthProvider, linkWithPopup, signInWithPopup } = await import('firebase/auth');
		if (nativePlatform()) return this._signInNatively(auth, 'google');

		const provider = new GoogleAuthProvider();
		return this._signIn(auth, {
			link: async (guest) => (await linkWithPopup(guest, provider)).user,
			signIn: async () => (await signInWithPopup(auth, provider)).user,
			credentialInUse: async (error) => GoogleAuthProvider.credentialFromError(error as never),
		});
	}

	/**
	 * Sign in with Apple. In the iOS app Apple's own sheet gives the credential; in the browser a popup does.
	 * It links and merges the same way as Google.
	 */
	async signInWithApple(): Promise<User> {
		const auth = await this._firebase.auth();
		if (!auth) throw new Error('Sign-in is only available in the browser.');

		const { OAuthProvider, linkWithPopup, signInWithPopup } = await import('firebase/auth');
		if (nativePlatform()) return this._signInNatively(auth, 'apple');

		const provider = webAppleProvider(OAuthProvider);
		return this._signIn(auth, {
			link: async (guest) => (await linkWithPopup(guest, provider)).user,
			signIn: async () => (await signInWithPopup(auth, provider)).user,
			credentialInUse: async (error) => OAuthProvider.credentialFromError(error as never),
		});
	}

	/** Signs out; a new guest takes its place at once, empty. */
	async signOut(): Promise<void> {
		const auth = await this._firebase.auth();
		if (auth) {
			const { signOut } = await import('firebase/auth');
			await Promise.all([...this.stores].map((store) => store.flush()));
			await signOut(auth);
		}
		await this._signOutNatively();
	}

	/**
	 * Deletes the user and everything stored for them, then the progress kept on this device; a new guest follows.
	 * Firebase only deletes a user who signed in recently, so a Google or Apple user signs in again first; that also
	 * confirms it is really the owner. For Apple, the fresh authorization also lets Firebase revoke the Apple token.
	 */
	async deleteAccount(): Promise<void> {
		const auth = await this._firebase.auth();
		const user = auth?.currentUser;
		if (!user) throw new Error('Not signed in.');

		const {
			deleteUser,
			GoogleAuthProvider,
			OAuthProvider,
			reauthenticateWithCredential,
			reauthenticateWithPopup,
			revokeAccessToken,
		} = await import('firebase/auth');
		const hasApple = user.providerData.some((info) => info.providerId === 'apple.com');
		let appleToken: string | undefined;
		if (!user.isAnonymous) {
			if (nativePlatform()) {
				const { credential, authorizationCode } = await this._nativeSignIn(hasApple ? 'apple' : 'google');
				await reauthenticateWithCredential(user, credential);
				appleToken = authorizationCode;
			} else if (hasApple) {
				const result = await reauthenticateWithPopup(user, webAppleProvider(OAuthProvider));
				appleToken = OAuthProvider.credentialFromResult(result)?.accessToken;
			} else {
				await reauthenticateWithPopup(user, new GoogleAuthProvider());
			}
		}
		try {
			// nothing may be on its way to the server when its data is deleted
			await Promise.all([...this.stores].map((store) => store.close()));
			await this._account.deleteData(user.uid);
			for (const store of this.stores) store.forget(user.uid);
			if (appleToken) await revokeAccessToken(auth, appleToken).catch((error) => console.error(error));
			await deleteUser(user);
		} catch (error) {
			for (const store of this.stores) store.open();
			throw error;
		}
		await this._signOutNatively();
		for (const key of [PRACTICE_STORAGE_KEY, PRACTICE_STORAGE_KEY + '_sync', `${PRACTICE_STORAGE_KEY}_left_${user.uid}`]) localStorage.removeItem(key);
		for (const key of [SYSTEMS_STORAGE_KEY, SYSTEMS_STORAGE_KEY + '_sync', `${SYSTEMS_STORAGE_KEY}_left_${user.uid}`]) localStorage.removeItem(key);
		for (const key of [READING_STORAGE_KEY, READING_STORAGE_KEY + '_sync', `${READING_STORAGE_KEY}_left_${user.uid}`]) localStorage.removeItem(key);
	}

	/** Links a guest to the account from the flow, or signs in; merges the guest's data when that account already exists. */
	private async _signIn(auth: Auth, flow: SignInFlow): Promise<User> {
		const guest = auth.currentUser?.isAnonymous ? auth.currentUser : null;

		let user: User;
		try {
			user = guest ? await flow.link(guest) : await flow.signIn();
		} catch (error) {
			if (!guest || (error as { code?: string }).code !== 'auth/credential-already-in-use') throw error;
			const credential = await flow.credentialInUse(error);
			if (!credential) throw error;
			const { signInWithCredential } = await import('firebase/auth');
			// the guest's results are on this device too, and move over when the progress services see the new user
			user = (await signInWithCredential(auth, credential)).user;
		}

		this.user.set(user);
		await this._account.saveIdentity(user);
		return user;
	}

	/** The same sign-in with the credential from the device's own sheet: Google blocks its popup inside an app. */
	private async _signInNatively(auth: Auth, provider: SignInProvider): Promise<User> {
		const [{ credential }, { linkWithCredential, signInWithCredential }] = await Promise.all([
			this._nativeSignIn(provider),
			import('firebase/auth'),
		]);
		return this._signIn(auth, {
			link: async (guest) => (await linkWithCredential(guest, credential)).user,
			signIn: async () => (await signInWithCredential(auth, credential)).user,
			// the error carries no credential here, unlike after a popup. Google's can be used again;
			// Apple's works only once, so its sheet opens a second time
			credentialInUse: async () => (provider === 'google' ? credential : (await this._nativeSignIn(provider)).credential),
		});
	}

	/**
	 * The Google or Apple sheet of the device. The plugin only fetches the token (`skipNativeAuth`); the Firebase
	 * JS SDK, which Firestore uses, signs in with it.
	 */
	private async _nativeSignIn(provider: SignInProvider): Promise<NativeSignIn> {
		const [{ FirebaseAuthentication }, { GoogleAuthProvider, OAuthProvider }] = await Promise.all([
			import('@capacitor-firebase/authentication'),
			import('firebase/auth'),
		]);
		try {
			if (provider === 'google') {
				const { credential } = await FirebaseAuthentication.signInWithGoogle({ skipNativeAuth: true });
				if (!credential?.idToken) throw new Error('Google did not return a token.');
				return { credential: GoogleAuthProvider.credential(credential.idToken, credential.accessToken) };
			}
			const { credential } = await FirebaseAuthentication.signInWithApple({ skipNativeAuth: true });
			if (!credential?.idToken) throw new Error('Apple did not return a token.');
			return {
				credential: new OAuthProvider('apple.com').credential({ idToken: credential.idToken, rawNonce: credential.nonce }),
				authorizationCode: credential.authorizationCode,
			};
		} catch (error) {
			// the plugin reports a closed sheet in words, not with a Firebase code
			if (isCancelled(error)) throw Object.assign(new Error('Sign-in cancelled.'), { code: 'auth/popup-closed-by-user' });
			throw error;
		}
	}

	/** Clears the Google session of the device too, so the next sign-in offers the choice of account. */
	private async _signOutNatively(): Promise<void> {
		if (!nativePlatform()) return;
		const { FirebaseAuthentication } = await import('@capacitor-firebase/authentication');
		await FirebaseAuthentication.signOut().catch(() => undefined);
	}

	private async _restore(): Promise<void> {
		const auth = await this._firebase.auth();
		if (!auth) {
			this.user.set(null);
			return;
		}

		const { onAuthStateChanged } = await import('firebase/auth');
		await new Promise<void>((resolve) => {
			onAuthStateChanged(auth, (user) => {
				if (user) {
					this.user.set(user);
					resolve();
				} else {
					// nobody yet, or just signed out: a guest takes over
					void this._signInAsGuest(auth).catch((error) => {
						console.error('Could not sign in as a guest.', error);
						this.user.set(null);
						resolve();
					});
				}
			});
		});
	}

	private async _signInAsGuest(auth: Auth) {
		const { signInAnonymously } = await import('firebase/auth');
		await signInAnonymously(auth);
	}
}

/** The picture of the user. Linking Google to a guest leaves `photoURL` empty on the user, while the Google
 * profile (with the picture) sits in `providerData`, so look there too.
 */
export function userPhoto(user: User | null | undefined): string | null {
	return user?.photoURL || user?.providerData.find((info) => info.photoURL)?.photoURL || null;
}

/** The Apple provider for the browser popup, asking for the email and the name. */
function webAppleProvider(OAuthProvider: typeof import('firebase/auth').OAuthProvider) {
	const provider = new OAuthProvider('apple.com');
	provider.addScope('email');
	provider.addScope('name');
	return provider;
}

/**
 * The platform of the native app, or `null` in the browser. The Capacitor bridge sets window.Capacitor inside
 * the app; checked without loading @capacitor/core.
 */
function nativePlatform(): 'ios' | 'android' | null {
	const platform = (globalThis as { Capacitor?: { getPlatform?: () => string } }).Capacitor?.getPlatform?.();
	return platform === 'ios' || platform === 'android' ? platform : null;
}

function isCancelled(error: unknown): boolean {
	const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
	return /cancel|error 1001/i.test(`${code ?? ''} ${message ?? error}`);
}
