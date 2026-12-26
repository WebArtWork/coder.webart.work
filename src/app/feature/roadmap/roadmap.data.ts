import { CHALLENGES, ChallengeCard } from '../challenges/challenges.data';
import { THEORY_MODULES, THEORY_TOPICS, TheoryCard, TheoryModule } from '../theory/theory.data';

/**
 * The challenge that closes each module: the one that applies the most lessons of that module,
 * each challenge used once.
 */
const CHECKPOINTS: Record<string, string> = {
	'01-programming-principles': 'sys-02-fix',
	'02-software-architecture': 'sys-02-review',
	'03-design-patterns': 'sys-02-extend',
	'04-algorithms-data-structures': 'sys-10-optimize',
	'05-distributed-systems': 'sys-03-optimize',
	'06-database-engineering': 'sys-06-optimize',
	'07-api-integration': 'sys-01-build',
	'08-security-engineering': 'sys-12-extend',
	'09-testing-code-quality': 'sys-01-fix',
	'10-devops-reliability': 'sys-08-optimize',
	'11-engineering-decisions': 'sys-07-review',
	'12-ai-driven-engineering': 'sys-11-build',
};

/** One stage of the roadmap: a module's lessons in order, then its checkpoint challenge. */
export interface RoadmapStage {
	number: number;
	module: TheoryModule;
	lessons: TheoryCard[];
	checkpoint: ChallengeCard;
}

export const ROADMAP_STAGES: RoadmapStage[] = THEORY_MODULES.map((module, index) => ({
	number: index + 1,
	module,
	lessons: THEORY_TOPICS.filter((topic) => topic.module === module.slug).sort(
		(a, b) => a.number - b.number,
	),
	checkpoint: CHALLENGES.find((challenge) => challenge.slug === CHECKPOINTS[module.slug])!,
}));
