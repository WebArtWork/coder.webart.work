import { isPlatformBrowser } from '@angular/common';
import { inject, PLATFORM_ID, Service } from '@angular/core';
import type { Auth } from 'firebase/auth';
import type { Firestore } from 'firebase/firestore';
import { environment } from '../../../environments/environment';

/**
 * Initializes Firebase lazily and in the browser only. The SDK is a separate chunk,
 * so it stays out of the initial bundle, and prerender never touches the network.
 */
@Service()
export class FirebaseService {
	private readonly _isBrowser = isPlatformBrowser(inject(PLATFORM_ID));

	private _app: Promise<import('firebase/app').FirebaseApp> | null = null;
	private _auth: Promise<Auth> | null = null;
	private _firestore: Promise<Firestore> | null = null;

	/** `null` on the server. */
	async auth(): Promise<Auth | null> {
		if (!this._isBrowser) return null;
		this._auth ??= (async () => {
			const app = await this._getApp();
			const { browserLocalPersistence, getAuth, indexedDBLocalPersistence, initializeAuth } = await import('firebase/auth');
			// The iOS app signs in with the native sheets, never a popup. getAuth() also loads the popup iframe,
			// which can stall inside the iOS web view and leave the session check waiting forever.
			const platform = (globalThis as { Capacitor?: { getPlatform?: () => string } }).Capacitor?.getPlatform?.();
			return platform === 'ios'
				? initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence] })
				: getAuth(app);
		})();
		return this._auth;
	}

	/** `null` on the server. */
	async firestore(): Promise<Firestore | null> {
		if (!this._isBrowser) return null;
		this._firestore ??= (async () => {
			const { initializeFirestore } = await import('firebase/firestore');
			// optional fields of a system can be undefined, which Firestore refuses unless told to skip them
			return initializeFirestore(await this._getApp(), { ignoreUndefinedProperties: true });
		})();
		return this._firestore;
	}

	private _getApp() {
		this._app ??= import('firebase/app').then(({ initializeApp }) =>
			initializeApp(environment.firebase),
		);
		return this._app;
	}
}
