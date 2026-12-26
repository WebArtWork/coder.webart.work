import { Component, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { IconComponent } from '../../components/icon/icon.component';
import { I18nService } from '../../feature/i18n/i18n.service';
import { TPipe } from '../../feature/i18n/t.pipe';
import { ROADMAP_STAGES } from '../../feature/roadmap/roadmap.data';
import { pick, THEORY_TOPICS } from '../../feature/theory/theory.data';

/** Where each step sits across the trail, in percent of its width: a gentle zigzag. */
const SWAY = [50, 70, 78, 70, 50, 30, 22, 30, 50, 70, 50];
/** The height of one step, in viewBox units; the trail is drawn 100 units wide. */
const ROW = 100;

/**
 * The roadmap: one module at a time as a trail of its lessons, ending in a checkpoint challenge.
 * Static for now: nothing is marked done, and the first lesson of the module is the next step.
 */
@Component({
	imports: [IconComponent, RouterLink, TPipe],
	templateUrl: './roadmap.component.html',
})
export class RoadmapComponent {
	private readonly _route = inject(ActivatedRoute);

	protected readonly language = inject(I18nService).language;
	protected readonly pick = pick;
	protected readonly stages = ROADMAP_STAGES;
	protected readonly totalLessons = THEORY_TOPICS.length;

	protected readonly index = signal(0);
	protected readonly stage = computed(() => this.stages[this.index()]);

	/** The lessons and the checkpoint, each with its place on the trail. */
	protected readonly steps = computed(() => {
		const { lessons, checkpoint } = this.stage();
		const items = [
			...lessons.map((lesson, i) => ({ kind: 'lesson' as const, lesson, order: i + 1 })),
			{ kind: 'checkpoint' as const, checkpoint },
		];
		return items.map((item, i) => {
			const x = SWAY[i % SWAY.length];
			return { ...item, x, labelLeft: x > 50 };
		});
	});

	/** The trail behind the steps: a smooth curve through their centres. */
	protected readonly trail = computed(() => {
		const points = this.steps().map((step, i) => [step.x, i * ROW + ROW / 2]);
		return points
			.map(([x, y], i) => {
				if (!i) return `M${x} ${y}`;
				const [px, py] = points[i - 1];
				return `C${px} ${py + ROW / 2} ${x} ${y - ROW / 2} ${x} ${y}`;
			})
			.join(' ');
	});
	protected readonly height = computed(() => this.steps().length * ROW);

	/** Nothing is tracked yet, so every bar is empty and the module starts at its first lesson. */
	protected readonly moduleDone = 0;
	protected readonly courseDone = 0;
	protected readonly next = computed(() => this.stage().lessons[0]);

	constructor() {
		this._route.fragment.pipe(takeUntilDestroyed()).subscribe((slug) => {
			const index = this.stages.findIndex((stage) => stage.module.slug === slug);
			if (index >= 0) this.index.set(index);
		});
	}

	protected go(step: number) {
		this.index.update((index) => Math.min(this.stages.length - 1, Math.max(0, index + step)));
	}
}
