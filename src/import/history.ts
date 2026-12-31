import { SkipReason } from './types';

/** Less than this is what rounding leaves behind, not a holding. */
const DUST = 1e-6;

interface Lot {
  day?: string;
  /** Shares at the time of the first trade: `units * scale` is what they are today, after splits. */
  units: number;
  /** What the lot cost in total, or why that is not known. */
  cost: number | SkipReason;
}

export type HistoryResult = { quantity: number; buyPrice: number; buyDate?: string } | { skip: SkipReason } | undefined;

/**
 * One symbol in one account, worked out from its trades. The trades must come oldest first. Shares are sold first in,
 * first out, so what is left are the latest ones. Anything that does not add up makes the whole symbol unknown: a wrong
 * holding is worse than a missing one.
 */
export class PositionHistory {
  private lots: Lot[] = [];
  /** The oldest lot that is left. The ones before it are sold; removing them one by one would be slow in a long history. */
  private first = 0;
  private held = 0;
  /** All splits so far, multiplied. Kept here so that a split does not have to touch every lot. */
  private scale = 1;
  private failed?: SkipReason;

  /** `cost` is the total paid with fees, or the reason to give when these shares are still held at the end. */
  buy(quantity: number, cost: number | SkipReason, day?: string): void {
    if (this.failed) return;
    if (!(quantity > 0)) return this.fail('unreadable');
    this.lots.push({ day, units: quantity / this.scale, cost });
    this.held += quantity;
  }

  /** Shares that leave, whether sold or moved away. */
  sell(quantity: number): void {
    if (this.failed) return;
    if (!(quantity >= 0)) return this.fail('unreadable');
    if (quantity > this.held + DUST) return this.fail('incomplete-history');
    let units = quantity / this.scale;
    while (units > 0 && this.first < this.lots.length) {
      const lot = this.lots[this.first];
      if (lot.units <= units * (1 + 1e-9)) {
        units -= lot.units;
        this.first++;
        continue;
      }
      const kept = (lot.units - units) / lot.units;
      lot.units *= kept;
      if (typeof lot.cost === 'number') lot.cost *= kept;
      units = 0;
    }
    this.held -= quantity;
    if (this.held < DUST) this.clear();
  }

  /** A split that adds shares at no cost, spread over the shares held. */
  split(added: number): void {
    this.rescale(this.held + added);
  }

  /** A split booked as all old shares out and the new ones in. */
  exchange(removed: number, added: number): void {
    if (this.failed) return;
    // More or fewer shares than were bought here: trades are missing.
    if (!(Math.abs(removed - this.held) <= 1e-4)) return this.fail('incomplete-history');
    if (added < DUST) this.clear();
    else this.rescale(added);
  }

  fail(reason: SkipReason): void {
    this.failed ??= reason;
  }

  /** What is held at the end; undefined when everything was sold. */
  result(): HistoryResult {
    if (this.failed) return { skip: this.failed };
    let units = 0;
    let cost = 0;
    let buyDate: string | undefined;
    const unknown = new Map<SkipReason, number>();
    for (let i = this.first; i < this.lots.length; i++) {
      const lot = this.lots[i];
      if (typeof lot.cost === 'string') {
        unknown.set(lot.cost, (unknown.get(lot.cost) ?? 0) + lot.units);
        continue;
      }
      units += lot.units;
      cost += lot.cost;
      buyDate ??= lot.day;
    }
    for (const [skip, u] of unknown) if (u * this.scale >= DUST) return { skip };
    const quantity = units * this.scale;
    if (quantity < DUST) return undefined;
    return { quantity, buyPrice: cost / quantity, buyDate };
  }

  private rescale(quantity: number): void {
    if (this.failed) return;
    const scale = (this.scale * quantity) / this.held;
    if (this.held < DUST || !(scale > 0) || !Number.isFinite(scale)) return this.fail('incomplete-history');
    this.scale = scale;
    this.held = quantity;
  }

  private clear(): void {
    this.lots = [];
    this.first = 0;
    this.held = 0;
    this.scale = 1;
  }
}
