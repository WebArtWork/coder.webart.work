import { inject, Service } from '@angular/core';
import { mergeScores, PracticeScores, sameScores } from '../practice/practice-score';
import { mergeSystems, sameSystems, SystemItem } from '../systems/systems.model';
import { FirebaseService } from '../firebase/firebase.service';

/**
 * What is kept for a user in Firestore, under `users/{uid}/progress`. Rules: firestore.rules.
 * Results are always merged with the saved copy in a transaction, so a failed read or another device can never
 * make an older copy replace a newer one. When that fails, the result is `null` and this browser keeps its own copy.
 */
@Service()
export class UserDataService {
	private readonly _firebase = inject(FirebaseService);

	/** Adds results to the saved ones, keeping the better one of each lesson. Gives back everything that is saved now. */
	async mergeScores(uid: string, scores: PracticeScores): Promise<PracticeScores | null> {
		return this._merge<PracticeScores>(uid, 'practice', 'scores', {}, (saved) => mergeScores(scores, saved), sameScores);
	}

	/** Adds lessons marked as read to the saved ones. Gives back everything that is saved now. */
	async mergeReading(uid: string, read: string[]): Promise<string[] | null> {
		return this._merge<string[]>(
			uid,
			'reading',
			'read',
			[],
			(saved) => [...new Set([...saved, ...read])],
			(a, b) => a.length === b.length,
		);
	}

	/** Marks one lesson as read, or takes the mark off, leaving the other saved marks alone. */
	async setRead(uid: string, slug: string, read: boolean): Promise<void> {
		try {
			const db = await this._firebase.firestore();
			if (!db) return;
			const { arrayRemove, arrayUnion, doc, serverTimestamp, setDoc } = await import('firebase/firestore');
			await setDoc(
				doc(db, 'users', uid, 'progress', 'reading'),
				{ read: read ? arrayUnion(slug) : arrayRemove(slug), updatedAt: serverTimestamp() },
				{ merge: true },
			);
		} catch (error) {
			console.error('Could not save the lessons read.', error);
		}
	}

	/** Adds systems to the saved ones, keeping the newer copy of each and leaving out the removed ones. */
	async mergeSystems(uid: string, items: SystemItem[], removed: string[]): Promise<SystemItem[] | null> {
		return this._merge<SystemItem[]>(
			uid,
			'systems',
			'items',
			[],
			(saved) => mergeSystems(items, saved).filter((item) => !removed.includes(item.id)),
			sameSystems,
		);
	}

	private async _merge<T>(
		uid: string,
		id: string,
		field: string,
		empty: T,
		merge: (saved: T) => T,
		same: (a: T, b: T) => boolean,
	): Promise<T | null> {
		try {
			const db = await this._firebase.firestore();
			if (!db) return null;
			const { doc, runTransaction, serverTimestamp } = await import('firebase/firestore');
			const ref = doc(db, 'users', uid, 'progress', id);
			return await runTransaction(db, async (transaction) => {
				const saved = ((await transaction.get(ref)).data()?.[field] as T | undefined) ?? empty;
				const merged = merge(saved);
				if (!same(merged, saved)) transaction.set(ref, { [field]: merged, updatedAt: serverTimestamp() });
				return merged;
			});
		} catch (error) {
			console.error(`Could not save the progress (${id}).`, error);
			return null;
		}
	}
}
