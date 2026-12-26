import { inject, Service } from '@angular/core';
import { SyncedStore } from '../account/synced-store';
import { SharedSystemsService } from './shared-systems.service';
import { mergeSystems, SystemItem, SystemLink, SystemNode, SystemPoint, SYSTEMS_STORAGE_KEY } from './systems.model';
import { SystemMutations, SystemTemplate } from './systems.templates';

/** The user's systems. Kept in this browser and, for the current user, in Firestore, like the practice results. */
@Service()
export class SystemsService {
	private readonly _shared = inject(SharedSystemsService);
	/** A change is the system as it is now, or null when it was removed. */
	private readonly _store = new SyncedStore<SystemItem[], SystemItem | null>({
		key: SYSTEMS_STORAGE_KEY,
		doc: 'systems',
		field: 'items',
		empty: [],
		apply: (items, changes) =>
			mergeSystems(
				items.filter((item) => changes[item.id] !== null),
				Object.values(changes).filter((item) => !!item),
			),
		changesOf: (items) => Object.fromEntries(items.map((item) => [item.id, item])),
		// a drag does not save on every step
		delay: 600,
	});

	readonly items = this._store.value;

	constructor() {
		this._store.load();
	}

	get(id: string): SystemItem | undefined {
		return this.items().find((item) => item.id === id);
	}

	/**
	 * A new system: empty, or filled with a template, whose items get ids of their own. A challenge can damage
	 * the template's connections first (remove some, add wrong ones) for the learner to repair.
	 */
	create(name: string, template?: SystemTemplate, challenge?: { id: string; mutations?: SystemMutations }): SystemItem {
		const now = Date.now();
		const ids = new Map<string, string>();
		const fresh = (old: string) => ids.get(old) ?? ids.set(old, _id()).get(old)!;
		const remove = new Set(challenge?.mutations?.remove ?? []);
		const connections = [
			...(template?.connections ?? []).filter((link) => !remove.has(`${link.from}->${link.to}`)),
			...(challenge?.mutations?.add ?? []).map((link, index) => ({ ...link, id: `defect-${index}` })),
		];
		const item: SystemItem = {
			id: _id(),
			name: name.trim(),
			nodes: (template?.nodes ?? []).map((node) => ({ ...node, id: fresh(node.id), parentId: fresh(node.parentId) })),
			links: connections.map((link) => ({ ...link, id: _id(), from: fresh(link.from), to: fresh(link.to) })),
			groups: (template?.groups ?? []).map((group) => ({ ...group, id: fresh(group.id) })),
			templateId: template?.id,
			challengeId: challenge?.id,
			createdAt: now,
			updatedAt: now,
		};
		this._store.change({ [item.id]: item });
		return item;
	}

	/** The checkpoints ticked off and the decision record of a challenge system. */
	setChallengeWork(id: string, work: { checks?: number[]; adr?: string }) {
		this._update(id, (item) => ({ ...item, ...work }));
	}

	/** The notes about the system, and whether the shared page shows the template's notes. */
	setAbout(id: string, about: { notes?: string; showTemplateInfo?: boolean }) {
		this._update(id, (item) => ({ ...item, ...about }));
	}

	/** Remembers the id of the item's read-only copy, so sharing it again refreshes the same link. */
	setShareId(id: string, shareId: string) {
		this._update(id, (item) => ({ ...item, shareId }));
	}

	rename(id: string, name: string) {
		this._update(id, (item) => ({ ...item, name: name.trim() || item.name }));
	}

	/** Removes the system, and its read-only copy if it was shared. */
	remove(id: string) {
		const shareId = this.get(id)?.shareId;
		this._store.change({ [id]: null });
		if (shareId) void this._shared.remove(shareId).catch((error) => console.error('Could not remove the shared copy.', error));
	}

	addNode(id: string, slug: string, position: SystemPoint): SystemNode {
		const node: SystemNode = { id: _id(), slug, position };
		this._update(id, (item) => ({ ...item, nodes: [...item.nodes, node] }));
		return node;
	}

	/** Moves components and groups; a group dragged on the canvas brings its components along. */
	moveItems(id: string, moves: { id: string; position: SystemPoint }[]) {
		const to = new Map(moves.map((move) => [move.id, move.position]));
		this._update(id, (item) => ({
			...item,
			nodes: item.nodes.map((node) => ({ ...node, position: to.get(node.id) ?? node.position })),
			groups: item.groups?.map((group) => ({ ...group, position: to.get(group.id) ?? group.position })),
		}));
	}

	/** Removes components with their connections, groups (their components stay), and connections on their own. */
	removeItems(id: string, nodeIds: string[], linkIds: string[], groupIds: string[] = []) {
		this._update(id, (item) => ({
			...item,
			nodes: item.nodes.filter((node) => !nodeIds.includes(node.id)).map((node) => (node.parentId && groupIds.includes(node.parentId) ? { ...node, parentId: undefined } : node)),
			links: item.links.filter((link) => !linkIds.includes(link.id) && !nodeIds.includes(link.from) && !nodeIds.includes(link.to)),
			groups: item.groups?.filter((group) => !groupIds.includes(group.id)),
		}));
	}

	/** A lesson cannot lead to itself, and the same connection is made once. */
	addLink(id: string, from: string, to: string): SystemLink | null {
		const item = this.get(id);
		if (!item || from === to || item.links.some((link) => link.from === from && link.to === to)) return null;
		const link: SystemLink = { id: _id(), from, to };
		this._update(id, (current) => ({ ...current, links: [...current.links, link] }));
		return link;
	}

	private _update(id: string, change: (item: SystemItem) => SystemItem) {
		const item = this.get(id);
		// always later than before, also when another device with a clock ahead of this one saved it
		if (item) this._store.change({ [id]: { ...change(item), updatedAt: Math.max(Date.now(), item.updatedAt + 1) } });
	}
}

const _id = (): string => crypto.randomUUID();
