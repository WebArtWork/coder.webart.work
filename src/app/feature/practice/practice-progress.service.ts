import { Service } from '@angular/core';
import { SyncedStore } from '../account/synced-store';
import { mergeScores, PRACTICE_STORAGE_KEY, PracticeScore, PracticeScores, scoreTotal } from './practice-score';

export type { PracticeScore } from './practice-score';

/**
 * The best result per lesson. It is kept in this browser and, for the current user (a guest or a signed-in
 * account), in Firestore, so it follows the user to another device and into the account they sign in with.
 */
@Service()
export class PracticeProgressService {
	private readonly _store = new SyncedStore<PracticeScores, PracticeScore>({
		key: PRACTICE_STORAGE_KEY,
		doc: 'practice',
		field: 'scores',
		empty: {},
		apply: mergeScores,
		changesOf: (scores) => scores,
	});

	readonly scores = this._store.value;

	constructor() {
		this._store.load();
	}

	get(slug: string): PracticeScore | undefined {
		return this.scores()[slug];
	}

	/** Keeps the result when it beats the saved one. */
	record(slug: string, score: PracticeScore) {
		const best = this.get(slug);
		if (!best || scoreTotal(score) > scoreTotal(best)) this._store.change({ [slug]: score });
	}
}
