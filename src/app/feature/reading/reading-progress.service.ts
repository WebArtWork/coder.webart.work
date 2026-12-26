import { isPlatformBrowser } from '@angular/common';
import { computed, effect, inject, PLATFORM_ID, Service, signal, untracked } from '@angular/core';
import type { User } from 'firebase/auth';
import { UserDataService } from '../account/user-data.service';
import { AuthService } from '../auth/auth.service';
import { PracticeProgressService } from '../practice/practice-progress.service';
import { READING_STORAGE_KEY } from './reading.model';

/**
 * The lessons the user has read, marked on the lesson page. A lesson with a practice result counts as read too.
 * Kept in this browser and, for the current user, in Firestore, like the practice results.
 */
@Service()
export class ReadingProgressService {
	private readonly _isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
	private readonly _auth = inject(AuthService);
	private readonly _data = inject(UserDataService);
	private readonly _practice = inject(PracticeProgressService);
	private _current: { uid: string; guest: boolean } | null = null;
	/** Marks taken off while the saved ones were loading, so they do not come back. */
	private readonly _unmarked = new Set<string>();

	/** Slugs the user marked as read. */
	readonly marked = signal<string[]>(this._load());
	/** Slugs the user marked or practiced. */
	readonly read = computed(() => new Set([...this.marked(), ...Object.keys(this._practice.scores())]));

	constructor() {
		effect(() => {
			const user = this._auth.user();
			if (user) untracked(() => void this._adopt(user));
		});
	}

	isRead(slug: string): boolean {
		return this.read().has(slug);
	}

	toggle(slug: string) {
		const marked = this.marked();
		const read = !marked.includes(slug);
		this._setLocal(read ? [...marked, slug] : marked.filter((item) => item !== slug));
		if (read) this._unmarked.delete(slug);
		else this._unmarked.add(slug);
		if (this._current) void this._data.setRead(this._current.uid, slug, read);
	}

	/** A user arrived; as with the practice results, only a guest's marks move on to the next account. */
	private async _adopt(user: User) {
		const previous = this._current;
		this._current = { uid: user.uid, guest: user.isAnonymous };
		if (previous?.uid === user.uid) return;
		if (previous && (user.isAnonymous || !previous.guest)) this._setLocal([]);

		this._unmarked.clear();
		const saved = await this._data.mergeReading(user.uid, this.marked());
		if (!saved || this._current.uid !== user.uid) return;
		this._setLocal([...new Set([...this.marked(), ...saved])].filter((slug) => !this._unmarked.has(slug)));
		// the merge may have saved them again
		for (const slug of this._unmarked) void this._data.setRead(user.uid, slug, false);
	}

	private _setLocal(slugs: string[]) {
		this.marked.set(slugs);
		if (!this._isBrowser) return;
		try {
			localStorage.setItem(READING_STORAGE_KEY, JSON.stringify(slugs));
		} catch {
			// storage full or blocked: the marks last for this visit only
		}
	}

	private _load(): string[] {
		if (!this._isBrowser) return [];
		try {
			const raw = localStorage.getItem(READING_STORAGE_KEY);
			return raw ? (JSON.parse(raw) as string[]) : [];
		} catch {
			return [];
		}
	}
}
