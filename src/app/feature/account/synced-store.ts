import { isPlatformBrowser } from '@angular/common';
import { effect, inject, PLATFORM_ID, signal, untracked } from '@angular/core';
import type { User } from 'firebase/auth';
import { AuthService } from '../auth/auth.service';
import { FirebaseService } from '../firebase/firebase.service';

/** Changes by id: a lesson, an exercise, a system. */
export type Changes<V> = Record<string, V>;

export interface SyncedStoreOptions<T, V> {
	/** Where the value is kept in this browser. */
	key: string;
	/** Where it is kept for the user: `users/{uid}/progress/{doc}`, in `field`. Rules: firestore.rules. */
	doc: string;
	field: string;
	empty: T;
	/** The value with the changes made to it. */
	apply(value: T, changes: Changes<V>): T;
	/** Everything in the value as changes, to add it to another account. */
	changesOf(value: T): Changes<V>;
	/** How long to wait for more changes before saving. */
	delay?: number;
}

/** Whose value this browser holds, and the changes the server does not have yet. */
interface Holder<V> {
	uid: string;
	guest: boolean;
	changes: Changes<V>;
}

const FLUSH_LIMIT_MS = 5000;

/**
 * Progress kept in this browser and, for the current user, in Firestore. Only changes are sent, and they are
 * added to what the server holds, so a device with older data never overwrites newer data. A change stays in the
 * list until the server has it, also after a reload or a sign-out. Only a guest's progress moves on, into the
 * account they sign in with. Create it in an injection context, then call `load()`.
 */
export class SyncedStore<T, V> {
	private readonly _isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
	private readonly _auth = inject(AuthService);
	private readonly _firebase = inject(FirebaseService);
	private readonly _value;
	readonly value;

	private _holder: { uid: string; guest: boolean } | null = null;
	private _changes: Changes<V> = {};
	/** The user this visit already works for. */
	private _adopted: string | null = null;
	private _loaded = false;
	private _timer: ReturnType<typeof setTimeout> | undefined;
	/** While the account is being deleted nothing may be saved. */
	private _closed = false;
	/** One save after another. */
	private _queue = Promise.resolve();

	constructor(private readonly _options: SyncedStoreOptions<T, V>) {
		this._value = signal<T>(_options.empty);
		this.value = this._value.asReadonly();
		effect(() => {
			const user = this._auth.user();
			if (user) untracked(() => this._adopt(user));
		});
		if (!this._isBrowser) return;
		this._auth.stores.add(this);
		window.addEventListener('online', () => void this._sync());
	}

	/** Reads this browser's copy, once. */
	load() {
		if (this._loaded || !this._isBrowser) return;
		this._loaded = true;
		const { key, empty } = this._options;
		const value = this._read<T>(key);
		if (value && typeof value === 'object' && Array.isArray(value) === Array.isArray(empty)) this._value.set(value);
		const holder = this._read<Holder<V>>(this._holderKey());
		if (!holder?.uid) return;
		this._holder = { uid: holder.uid, guest: holder.guest };
		this._changes = holder.changes ?? {};
	}

	change(changes: Changes<V>) {
		this.load();
		this._value.set(this._options.apply(this._value(), changes));
		this._changes = { ...this._changes, ...changes };
		this._persist();
		clearTimeout(this._timer);
		this._timer = setTimeout(() => void this._sync(), this._options.delay ?? 0);
	}

	/** Sends what is left before the user signs out; without a connection it waits for their next sign-in here. */
	async flush(): Promise<void> {
		clearTimeout(this._timer);
		await Promise.race([this._sync(), new Promise<void>((resolve) => setTimeout(resolve, FLUSH_LIMIT_MS))]);
	}

	/** Before the account is deleted: waits for the save that is running, however long it takes, and starts no other. */
	async close(): Promise<void> {
		clearTimeout(this._timer);
		this._closed = true;
		await this._queue;
	}

	/** Saves again, when the account could not be deleted. */
	open() {
		this._closed = false;
		const user = this._auth.user();
		if (user) this._adopt(user);
		void this._sync();
	}

	/** Removes everything of a deleted user from this browser. */
	forget(uid: string) {
		clearTimeout(this._timer);
		this._holder = null;
		this._adopted = null;
		this._closed = false;
		this._changes = {};
		this._value.set(this._options.empty);
		for (const key of [this._options.key, this._holderKey(), this._leftKey(uid)]) this._remove(key);
	}

	private _adopt(user: User) {
		this.load();
		const { empty, apply, changesOf } = this._options;
		const holder = this._holder;
		this._holder = { uid: user.uid, guest: user.isAnonymous };
		if (this._adopted === user.uid) {
			this._persist();
			return;
		}
		this._adopted = user.uid;
		clearTimeout(this._timer);

		if (holder?.uid !== user.uid) {
			// what this user changed here without a connection before signing out
			const left = this._read<Changes<V>>(this._leftKey(user.uid)) ?? {};
			// data without a holder was saved before holders were kept
			if (!holder || (holder.guest && !user.isAnonymous)) {
				this._value.set(apply(this._value(), left));
				this._changes = { ...left, ...changesOf(this._value()) };
			} else {
				if (!holder.guest && Object.keys(this._changes).length) this._write(this._leftKey(holder.uid), this._changes);
				this._value.set(apply(empty, left));
				this._changes = left;
			}
		}
		if (this._persist()) this._remove(this._leftKey(user.uid));
		void this._sync();
	}

	private _sync(): Promise<void> {
		this._queue = this._queue.then(() => this._send());
		return this._queue;
	}

	/** Adds the changes to the saved value and takes over everything that is saved. */
	private async _send(): Promise<void> {
		const uid = this._holder?.uid;
		if (this._closed || !uid || this._adopted !== uid) return;
		const { doc: id, field, empty, apply } = this._options;
		const sent = this._changes;
		let merged: T | undefined;
		let saved = false;
		try {
			const db = await this._firebase.firestore();
			if (!db) return;
			const { doc, runTransaction, serverTimestamp } = await import('firebase/firestore');
			const ref = doc(db, 'users', uid, 'progress', id);
			await runTransaction(db, async (transaction) => {
				merged = apply(((await transaction.get(ref)).data()?.[field] as T | undefined) ?? empty, sent);
				if (Object.keys(sent).length) transaction.set(ref, { [field]: merged, updatedAt: serverTimestamp() });
			});
			saved = true;
		} catch (error) {
			console.error(`Could not save the progress (${id}).`, error);
		}
		// the user can change, and more can change, while this runs
		if (this._holder?.uid !== uid || merged === undefined) return;
		if (saved) this._changes = Object.fromEntries(Object.entries(this._changes).filter(([key, change]) => sent[key] !== change));
		this._value.set(apply(merged, this._changes));
		this._persist();
	}

	private _persist(): boolean {
		const value = this._write(this._options.key, this._value());
		return !this._holder || (this._write(this._holderKey(), { ...this._holder, changes: this._changes }) && value);
	}

	private _holderKey() {
		return this._options.key + '_sync';
	}

	private _leftKey(uid: string) {
		return `${this._options.key}_left_${uid}`;
	}

	private _read<R>(key: string): R | null {
		try {
			return JSON.parse(localStorage.getItem(key) ?? 'null') as R | null;
		} catch {
			return null;
		}
	}

	private _write(key: string, value: unknown): boolean {
		try {
			localStorage.setItem(key, JSON.stringify(value));
			return true;
		} catch {
			// storage full or blocked: it lasts for this visit only
			return false;
		}
	}

	private _remove(key: string) {
		try {
			localStorage.removeItem(key);
		} catch {
			// storage blocked
		}
	}
}
