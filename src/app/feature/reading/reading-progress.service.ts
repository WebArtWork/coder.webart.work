import { computed, inject, Service } from '@angular/core';
import { SyncedStore } from '../account/synced-store';
import { PracticeProgressService } from '../practice/practice-progress.service';
import { READING_STORAGE_KEY } from './reading.model';

/**
 * The lessons the user has read, marked on the lesson page. A lesson with a practice result counts as read too.
 * Kept in this browser and, for the current user, in Firestore, like the practice results.
 */
@Service()
export class ReadingProgressService {
	private readonly _practice = inject(PracticeProgressService);
	private readonly _store = new SyncedStore<string[], boolean>({
		key: READING_STORAGE_KEY,
		doc: 'reading',
		field: 'read',
		empty: [],
		apply: (marked, changes) => [
			...marked.filter((slug) => changes[slug] !== false),
			...Object.keys(changes).filter((slug) => changes[slug] && !marked.includes(slug)),
		],
		changesOf: (marked) => Object.fromEntries(marked.map((slug) => [slug, true])),
	});

	/** Slugs the user marked as read. */
	readonly marked = this._store.value;
	/** Slugs the user marked or practiced. */
	readonly read = computed(() => new Set([...this.marked(), ...Object.keys(this._practice.scores())]));

	constructor() {
		this._store.load();
	}

	isRead(slug: string): boolean {
		return this.read().has(slug);
	}

	toggle(slug: string) {
		this._store.change({ [slug]: !this.marked().includes(slug) });
	}
}
