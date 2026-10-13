import type {IhgOffersPageResult, IhgOffersPageStatus, IhgPropertyProjection} from '../../../../browser-extension/src/hotel/providers/ihg/search-page.js';
import {type ihgOffersPagePhases, type IhgPriceQuery, type IhgPricedHotel} from '../../../../browser-extension/src/hotel/providers/ihg/protocol.js';
import {own} from './connector-observation.js';

type IhgOffersPagePhase = typeof ihgOffersPagePhases[number];
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const privateText = /[\x00-\x1f\x7f<>]|https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|authorization|password|passcode|credential|username)\s*[:=]/i;
const clean = (value: unknown, max: number, empty = false): string | null => {
    if (typeof value !== 'string') return null;
    const text = value.normalize('NFKC').replace(/\s+/g, ' ').trim();
    return (empty || text.length > 0) && text.length <= max && !privateText.test(text) ? text : null;
};
const data = own;
const list = (value: unknown, max: number): unknown[] | null => Array.isArray(value) && value.length <= max ? value : null;
const numeric = (value: unknown): number | null => {
    if (typeof value !== 'string' && typeof value !== 'number' || !/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(String(value))) return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 && number <= 1e9 ? number : null;
};

/** One selected hotel's offers response, already rebuilt from the projected `ihg.offers`
 * observation, to the page-side `IhgOffersPageResult`: a line-for-line port of the
 * projection in ihgOffersPage (search-page.ts 921-1350). The reads are the same
 * (a privacy-filtered scalar is `withheld`, never a string, like the null of 0.3's clean()). */
export function projectIhgOffers(tree: unknown, query: IhgPriceQuery, property: IhgPropertyProjection): IhgOffersPageResult {
    type Quote = IhgPricedHotel['quotes'][number];
    type Charge = Quote['charges'][number];
    type Rewards = IhgPricedHotel['rewards'];
    type Summary = Rewards['summary'];
    type RewardOffer = Rewards['offers'][number];
    type RewardPoints = NonNullable<RewardOffer['pointsOnly']>;
    type Mixed = NonNullable<RewardOffer['pointsCash']>;
    let progress: IhgOffersPagePhase = 'offers-shape';
    const outer = (status: IhgOffersPageStatus): IhgOffersPageResult => ({status, phase: progress, hotel: null, rewardSummary: null});
    if (!object(tree) || data(tree, 'startDate') !== query.checkIn || data(tree, 'endDate') !== query.checkOut) return outer('query-unverified');
    const hotels = list(data(tree, 'hotels'), 20);
    if (!hotels) return outer('site-changed');
    if (hotels.some(hotel => typeof data(hotel, 'hotelMnemonic') !== 'string' || data(hotel, 'hotelMnemonic') !== property.code)) return outer('query-unverified');
    return ((): IhgOffersPageResult => {
            const fail = (status: IhgOffersPageStatus): IhgOffersPageResult => ({ status, phase: progress, hotel: null, rewardSummary: null });
            const matches = hotels.filter(hotel => data(hotel, 'hotelMnemonic') === property.code);
            if (matches.length === 0)
                return { status: 'unavailable', phase: 'offers-correlation', hotel: null, rewardSummary: null };
            if (matches.length !== 1)
                return fail('query-unverified');
            const hotel = matches[0]!;
        progress = 'offers-projection';
        const currency = data(hotel, 'propertyCurrency');
        if (currency === undefined || currency === null) {
            progress = 'offers-projection-currency-absent';
            return fail('query-unverified');
        }
        if (currency !== 'USD') {
            progress = 'offers-projection-currency-unsupported';
            return fail('query-unverified');
        }
        // Names the first structural defect of a required list, never its contents.
        const gate = (value: unknown, max: number, absent: IhgOffersPagePhase, type: IhgOffersPagePhase, limit: IhgOffersPagePhase): unknown[] | null => {
            if (value === undefined || value === null)
                progress = absent;
            else if (!Array.isArray(value))
                progress = type;
            else if (value.length > max)
                progress = limit;
            else
                return value;
            return null;
        };
        const rateDetails = data(hotel, 'rateDetails'), definitions = list(data(rateDetails, 'feeTaxDefinitions'), 200) ?? [];
        const products = gate(data(hotel, 'productDefinitions'), 100, 'offers-projection-products-absent', 'offers-projection-products-type', 'offers-projection-products-limit');
        if (!products)
            return fail('site-changed');
        const plans = gate(data(hotel, 'ratePlanDefinitions'), 100, 'offers-projection-rate-plans-absent', 'offers-projection-rate-plans-type', 'offers-projection-rate-plans-limit');
        if (!plans)
            return fail('site-changed');
        // The response body is already capped at 2 MiB and each pass retains at most
        // 20 projected offers. A 1,000-row input bound accommodates the observed
        // provider fan-out while keeping both linear passes and all retained output
        // within the existing processing and transport budgets.
        const offers = gate(data(rateDetails, 'offers'), 1000, 'offers-projection-offers-absent', 'offers-projection-offers-type', 'offers-projection-offers-limit');
        if (!offers)
            return fail('site-changed');
        progress = 'offers-definitions';
        const productMap = new Map<string, unknown>(), planMap = new Map<string, unknown>();
        for (const item of products) {
            const code = data(item, 'inventoryTypeCode');
            if (typeof code !== 'string' || code.length < 1 || code.length > 32)
                continue;
            if (!productMap.has(code))
                productMap.set(code, item);
        }
        for (const item of plans) {
            const code = data(item, 'code');
            if (typeof code !== 'string' || code.length < 1 || code.length > 64)
                continue;
            if (!planMap.has(code))
                planMap.set(code, item);
        }
        const definitionMap = new Map<unknown, unknown>();
        for (const item of definitions) {
            const id = data(item, 'id');
            if (id !== undefined && !definitionMap.has(id))
                definitionMap.set(id, item);
        }
        const projected: Quote[] = [];
        const nights = (Date.parse(query.checkOut) - Date.parse(query.checkIn)) / 86400000;
        // v19: cash quotes are projected only when cash was requested; the loop body is unchanged.
        for (const offer of query.payments.includes('cash') ? offers : []) {
            progress = 'offers-definitions';
            if (projected.length >= 20)
                break;
            const rateCode = data(offer, 'ratePlanCode');
            if (typeof rateCode !== 'string' || rateCode.length < 1 || rateCode.length > 64)
                continue;
            const plan = planMap.get(rateCode);
            if (!plan || data(offer, 'availableStatus') !== 'AVAILABLE' || data(plan, 'isRewardNight') === true || data(offer, 'rewardNights') !== undefined || data(plan, 'areAmountsConfidential') === true)
                continue;
            const planName = [data(plan, 'name'), data(plan, 'providerDescription'), data(data(plan, 'additionalDescriptions'), 'longRateName')].filter(value => typeof value === 'string').join(' ').replace(/no breakfast|without breakfast|breakfast not included/gi, '');
            if (data(plan, 'isPackage') === true || /breakfast|dinner|meal|parking package|bonus points/i.test(planName))
                continue;
            const uses = list(data(offer, 'productUses'), 40);
            if (!uses)
                continue;
            const extras = uses.some(use => data(use, 'isMainProduct') !== true && Number(data(use, 'quantity')) > 0);
            const main = uses.filter(use => data(use, 'isMainProduct') === true);
            if (extras || main.length !== 1)
                continue;
            const use = main[0]!, roomCode = data(use, 'inventoryTypeCode');
            if (typeof roomCode !== 'string' || roomCode.length < 1 || roomCode.length > 32)
                continue;
            const definition = productMap.get(roomCode);
            if (!definition || data(definition, 'isAvailable') !== true || data(definition, 'isDisplayable') !== true || data(definition, 'productCode') !== 'SR')
                continue;
            progress = 'offers-room';
            const period = data(use, 'period'), guestCounts = list(data(use, 'guestCounts'), 20), rates = data(use, 'rates');
            if (data(period, 'start') !== query.checkIn || data(period, 'end') !== query.checkOut || data(use, 'quantity') !== 1 || !guestCounts || data(rates, 'pricingFrequency') !== 'PER_NIGHT' || data(rates, 'pricingMethod') !== 'PER_PRODUCT')
                return fail('site-changed');
            let adults = 0;
            for (const guest of guestCounts) {
                const count = data(guest, 'count'), type = data(guest, 'guestType');
                if (!Number.isSafeInteger(count) || Number(count) < 0)
                    return fail('site-changed');
                if (type === 'ADULT')
                    adults += Number(count);
                else if (Number(count) > 0)
                    return fail('query-unverified');
            }
            if (adults !== query.adults)
                return fail('query-unverified');
            progress = 'offers-occupancy';
            const roomName = clean(data(definition, 'inventoryTypeName'), 256), description = clean(data(definition, 'description') ?? '', 4096, true);
            const longName = data(data(plan, 'additionalDescriptions'), 'longRateName'), rateName = clean(typeof longName === 'string' ? longName : data(plan, 'name') ?? rateCode, 256);
            const policies = data(offer, 'policies'), refundable = data(policies, 'isRefundable');
            if (roomName === null || description === null || rateName === null)
                return fail('site-changed');
            if (typeof refundable !== 'boolean')
                continue;
            const cancelBlock = data(policies, 'cancellationNoShow'), cancellationRaw = data(cancelBlock, 'description'), deadlineRaw = data(data(cancelBlock, 'deadline'), 'dateTime'), cancellation = cancellationRaw === undefined ? null : clean(cancellationRaw, 4096, true), cancellationDeadline = deadlineRaw === undefined ? null : clean(deadlineRaw, 64, true);
            if (cancellationRaw !== undefined && cancellation === null || deadlineRaw !== undefined && cancellationDeadline === null)
                return fail('site-changed');
            progress = 'offers-policy';
            const total = data(offer, 'totalRate'), average = data(total, 'average'), base = numeric(data(average, 'baseAmount')), afterTax = numeric(data(average, 'amountAfterTax')), stay = numeric(data(total, 'amountAfterTax'));
            if (base === null || afterTax === null || stay === null)
                return fail('site-changed');
            const subtotals = list(data(total, 'feeTaxSubTotals'), 80);
            let withFees = numeric(data(average, 'basePlusExcludedFeesAmount'));
            if (withFees === null) {
                if (!subtotals)
                    return fail('site-changed');
                let excluded = 0;
                for (const subtotal of subtotals)
                    if (data(subtotal, 'otaCodeType') === 'FEE' && data(subtotal, 'isIncludedInRate') === false) {
                        const amount = numeric(data(subtotal, 'amount'));
                        if (amount === null)
                            return fail('site-changed');
                        excluded += amount;
                    }
                withFees = Math.round((base + excluded / nights) * 100) / 100;
            }
            if (withFees < base || afterTax + 0.02 < withFees || Math.abs(stay - afterTax * nights) > 0.02 * nights)
                return fail('site-changed');
            progress = 'offers-money';
            const charges: Charge[] = [];
            if (subtotals)
                for (const subtotal of subtotals) {
                    const kind = data(subtotal, 'otaCodeType');
                    if (!['FEE', 'TAX'].includes(String(kind)))
                        continue;
                    const included = data(subtotal, 'isIncludedInRate'), subtotalAmount = numeric(data(subtotal, 'amount'));
                    if (typeof included !== 'boolean' || subtotalAmount === null)
                        return fail('site-changed');
                    const rawGroups = data(subtotal, 'feeTaxGroups'), groups = rawGroups === undefined || Array.isArray(rawGroups) && rawGroups.length === 0 ? [{ amount: subtotalAmount, feeTaxDefIds: [] }] : list(rawGroups, 40);
                    if (!groups)
                        return fail('site-changed');
                    let sum = 0;
                    for (const group of groups) {
                        const amount = numeric(data(group, 'amount')), ids = list(data(group, 'feeTaxDefIds'), 40) ?? [];
                        if (amount === null)
                            return fail('site-changed');
                        sum += amount;
                        const rules: Charge['rules'] = [];
                        for (const id of ids) {
                            const definition = definitionMap.get(id);
                            if (!definition)
                                continue;
                            const name = clean(data(definition, 'name') ?? 'Hotel charge', 160), ruleDescription = data(definition, 'formattedDescription'), frequency = data(definition, 'chargeFrequency'), unit = data(definition, 'chargeUnit'), computation = data(definition, 'computationType'), currency = data(definition, 'currency'), paid = data(definition, 'isPaidAtHotel'), rawValues = data(definition, 'values'), values = rawValues === undefined ? [] : list(rawValues, 20);
                            if (name === null || ruleDescription !== undefined && clean(ruleDescription, 2048, true) === null || frequency !== undefined && clean(frequency, 80, true) === null || unit !== undefined && clean(unit, 80, true) === null || computation !== undefined && clean(computation, 80, true) === null || currency !== undefined && currency !== 'USD' || paid !== undefined && typeof paid !== 'boolean' || !values)
                                return fail('site-changed');
                            const projectedValues: string[] = [];
                            for (const row of values) {
                                const value = clean(String(data(row, 'value') ?? ''), 80, true);
                                if (value === null)
                                    return fail('site-changed');
                                projectedValues.push(value);
                            }
                            rules.push({ name, description: ruleDescription === undefined ? null : clean(ruleDescription, 2048, true), frequency: frequency === undefined ? null : clean(frequency, 80, true), unit: unit === undefined ? null : clean(unit, 80, true), computation: computation === undefined ? null : clean(computation, 80, true), values: projectedValues, currency: currency === undefined ? null : 'USD', paidAtHotel: paid === undefined ? null : paid as boolean });
                        }
                        const chargeName = clean(rules.map(rule => rule.name).join(' + ') || (kind === 'FEE' ? 'Hotel fees' : 'Taxes'), 160);
                        if (chargeName === null)
                            return fail('site-changed');
                        charges.push({ name: chargeName, kind: kind as 'FEE' | 'TAX', stayAmount: amount, includedInBase: included, rules });
                        if (charges.length > 40)
                            return fail('site-changed');
                    }
                    if (Math.abs(sum - subtotalAmount) > 0.02)
                        return fail('site-changed');
                }
            progress = 'offers-charges';
            projected.push({ roomCode, roomName, description, rateCode, rateName, refundable, memberRate: data(plan, 'isLoyaltyIdRequired') === true, cancellation, cancellationDeadline, averageNightlyBase: base, averageNightlyWithFees: withFees, averageNightlyWithTaxes: afterTax, stayTotalWithTaxes: stay, charges });
        }
        // v19 Reward Night pass over the same response, only when points or Points &
        // Cash was requested. It applies the cash path's correlation checks, never
        // reads the confidential reward `totalRate`, never calls `fail()` and never
        // changes cash: any problem marks only the reward part. Arithmetic is left to
        // the harness. The reward part has its own 96 KiB budget: drop Points & Cash
        // options first, then every reward offer (summary only).
        const wantsMixed = query.payments.includes('cash_points'), wantsRewards = wantsMixed || query.payments.includes('points');
        const encoder = new TextEncoder(), size = (value: unknown) => encoder.encode(JSON.stringify(value)).byteLength;
        const bucket = (count: number): Summary['rewardPlans'] => count === 0 ? 'none' : count < 10 ? '1-9' : count < 100 ? '10-99' : '100+';
        const tally = { plans: 0, offers: 0, correlated: 0, pointsOnly: 0, pointsCash: 0, options: 0 }, reasons = new Set<string>();
        const summary = (status: Summary['status'], mixedDropped = false): Summary => ({ status, rewardPlans: bucket(tally.plans), rewardOffers: bucket(tally.offers), correlated: bucket(tally.correlated), pointsOnly: bucket(tally.pointsOnly), pointsCash: bucket(tally.pointsCash), options: bucket(tally.options),
            reasons: (['availability', 'package', 'room', 'period', 'occupancy', 'shape', 'text', 'limit'] as Summary['reasons']).filter(reason => reasons.has(reason)), mixedDropped });
        const rewardPart = (): Rewards => {
            if (!wantsRewards)
                return { summary: summary('not-requested'), offers: [], fees: [] };
            const integer = (value: unknown): number | null => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
            const amount = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e9 ? value : null;
            const stayDate = (index: number) => new Date(Date.parse(query.checkIn + 'T00:00:00Z') + index * 86400000).toISOString().slice(0, 10);
            // Throws the closed reason `shape` or `period`.
            const points = (owner: unknown): RewardPoints => {
                const total = integer(data(owner, 'totalPoints')), average = amount(data(owner, 'averageDailyPoints')), rows = list(data(owner, 'daily'), 366);
                if (total === null || average === null || !rows)
                    throw 'shape';
                if (rows.length !== nights)
                    throw 'period';
                const daily = rows.map((row, index) => {
                    const day = data(row, 'stayDate'), count = integer(data(row, 'points'));
                    if (count === null)
                        throw 'shape';
                    if (day !== stayDate(index))
                        throw 'period';
                    return { stayDate: day as string, points: count };
                });
                return { totalPoints: total, averageDailyPoints: average, daily };
            };
            const mixed = (block: unknown): Mixed | null => {
                if (block === undefined || block === null)
                    return null;
                const invalid = (reason: string): Mixed => { reasons.add(reason); return { nonRefundable: null, options: [], invalid: true }; };
                if (typeof block !== 'object' || Array.isArray(block))
                    return invalid('shape');
                const refundRaw = data(block, 'nonRefundable'), nonRefundable = refundRaw === undefined ? null : clean(refundRaw, 8192);
                if (refundRaw !== undefined && nonRefundable === null)
                    return invalid('text');
                const raw = data(block, 'options');
                if (raw === undefined)
                    return { nonRefundable, options: [], invalid: false };
                if (!Array.isArray(raw))
                    return invalid('shape');
                if (raw.length > 20)
                    return invalid('limit');
                const options: Mixed['options'] = [];
                for (const option of raw) {
                    const depositId = data(option, 'depositId'), consent = clean(data(option, 'consent'), 8192), totalCash = amount(data(option, 'totalCash')), averageDailyCash = amount(data(option, 'averageDailyCash')), purchased = integer(data(option, 'totalPointsPurchased')), redeemed = integer(data(option, 'totalPointsRedeemed'));
                    if (typeof depositId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(depositId) || data(option, 'currency') !== 'USD' || totalCash === null || averageDailyCash === null || purchased === null || redeemed === null)
                        return invalid('shape');
                    if (consent === null)
                        return invalid('text');
                    let split: RewardPoints;
                    try {
                        split = points(option);
                    }
                    catch (reason) {
                        return invalid(reason === 'period' ? 'period' : 'shape');
                    }
                    options.push({ depositId, currency: 'USD', ...split, totalCash, averageDailyCash, totalPointsPurchased: purchased, totalPointsRedeemed: redeemed, consent });
                }
                return { nonRefundable, options, invalid: false };
            };
            for (const plan of plans)
                if (data(plan, 'isRewardNight') === true)
                    tally.plans++;
            const captured: RewardOffer[] = [];
            for (const offer of offers) {
                const rateCode = data(offer, 'ratePlanCode'), plan = typeof rateCode === 'string' ? planMap.get(rateCode) : undefined, block = data(offer, 'rewardNights');
                if (data(plan, 'isRewardNight') !== true && block === undefined)
                    continue;
                tally.offers++;
                if (captured.length >= 20) {
                    reasons.add('limit');
                    continue;
                }
                if (typeof rateCode !== 'string' || rateCode.length < 1 || rateCode.length > 64 || !plan) {
                    reasons.add('shape');
                    continue;
                }
                if (data(offer, 'availableStatus') !== 'AVAILABLE') {
                    reasons.add('availability');
                    continue;
                }
                const planName = [data(plan, 'name'), data(plan, 'providerDescription'), data(data(plan, 'additionalDescriptions'), 'longRateName')].filter(value => typeof value === 'string').join(' ').replace(/no breakfast|without breakfast|breakfast not included/gi, '');
                const uses = list(data(offer, 'productUses'), 40);
                if (!uses) {
                    reasons.add('shape');
                    continue;
                }
                if (data(plan, 'isPackage') === true || /breakfast|dinner|meal|parking package|bonus points/i.test(planName) || uses.some(use => data(use, 'isMainProduct') !== true && Number(data(use, 'quantity')) > 0)) {
                    reasons.add('package');
                    continue;
                }
                const main = uses.filter(use => data(use, 'isMainProduct') === true), use = main[0], roomCode = data(use, 'inventoryTypeCode'), definition = typeof roomCode === 'string' ? productMap.get(roomCode) : undefined;
                if (main.length !== 1 || typeof roomCode !== 'string' || roomCode.length < 1 || roomCode.length > 32 || !definition || data(definition, 'isAvailable') !== true || data(definition, 'isDisplayable') !== true || data(definition, 'productCode') !== 'SR') {
                    reasons.add('room');
                    continue;
                }
                const period = data(use, 'period');
                if (data(period, 'start') !== query.checkIn || data(period, 'end') !== query.checkOut || data(use, 'quantity') !== 1) {
                    reasons.add('period');
                    continue;
                }
                const guests = list(data(use, 'guestCounts'), 20);
                let adults = 0, mismatch = !guests;
                for (const guest of guests ?? []) {
                    const count = data(guest, 'count');
                    if (!Number.isSafeInteger(count) || Number(count) < 0) {
                        mismatch = true;
                        break;
                    }
                    if (data(guest, 'guestType') === 'ADULT')
                        adults += Number(count);
                    else if (Number(count) > 0)
                        mismatch = true;
                }
                if (mismatch || adults !== query.adults) {
                    reasons.add('occupancy');
                    continue;
                }
                tally.correlated++;
                const roomName = clean(data(definition, 'inventoryTypeName'), 256), description = clean(data(definition, 'description') ?? '', 4096, true), longName = data(data(plan, 'additionalDescriptions'), 'longRateName'), rateName = clean(typeof longName === 'string' ? longName : data(plan, 'name') ?? rateCode, 256);
                const policies = data(offer, 'policies'), refundable = data(policies, 'isRefundable'), cancelBlock = data(policies, 'cancellationNoShow'), cancellationRaw = data(cancelBlock, 'description'), deadlineRaw = data(data(cancelBlock, 'deadline'), 'dateTime');
                // Reward cancellation text is the Points & Cash points-refund term: up to 8192
                // characters, never truncated (a longer or unsafe term marks the offer `text`).
                const cancellation = cancellationRaw === undefined ? null : clean(cancellationRaw, 8192, true), cancellationDeadline = deadlineRaw === undefined ? null : clean(deadlineRaw, 64, true);
                if (roomName === null || description === null || rateName === null || cancellationRaw !== undefined && cancellation === null || deadlineRaw !== undefined && cancellationDeadline === null) {
                    reasons.add('text');
                    continue;
                }
                let pointsOnly: RewardPoints | null = null;
                const pure = data(block, 'pointsOnly');
                if (pure !== undefined && pure !== null) {
                    try {
                        pointsOnly = points(pure);
                    }
                    catch (reason) {
                        reasons.add(reason === 'period' ? 'period' : 'shape');
                        continue;
                    }
                }
                const pointsCash = wantsMixed ? mixed(data(block, 'pointsCash')) : null;
                if (!pointsOnly && (!pointsCash || !pointsCash.invalid && pointsCash.options.length === 0)) {
                    reasons.add('shape');
                    continue;
                }
                if (pointsOnly)
                    tally.pointsOnly++;
                if (pointsCash && !pointsCash.invalid && pointsCash.options.length) {
                    tally.pointsCash++;
                    tally.options += pointsCash.options.length;
                }
                captured.push({ roomCode, roomName, description, rateCode, rateName, refundable: typeof refundable === 'boolean' ? refundable : null, cancellation, cancellationDeadline, pointsOnly, pointsCash });
            }
            // Hotel fee rules shown with reward quotes (their reward applicability stays unverified).
            const fees: Rewards['fees'] = [];
            let feesValid = true;
            const describe = (value: unknown, max: number) => value === undefined ? null : clean(value, max, true);
            rules: for (const definition of definitions) {
                const parents = list(data(definition, 'parentTaxIds'), 40);
                if (data(definition, 'otaCodeType') !== 'FEE' && !(parents && parents.length))
                    continue;
                if (fees.length >= 20) {
                    reasons.add('limit');
                    feesValid = false;
                    break;
                }
                const name = clean(data(definition, 'name') ?? 'Hotel charge', 160), ruleDescription = data(definition, 'formattedDescription'), frequency = data(definition, 'chargeFrequency'), unit = data(definition, 'chargeUnit'), computation = data(definition, 'computationType'), currency = data(definition, 'currency'), paid = data(definition, 'isPaidAtHotel'), rawValues = data(definition, 'values'), values = rawValues === undefined ? [] : list(rawValues, 20);
                if (name === null || ruleDescription !== undefined && describe(ruleDescription, 2048) === null || frequency !== undefined && describe(frequency, 80) === null || unit !== undefined && describe(unit, 80) === null || computation !== undefined && describe(computation, 80) === null) {
                    reasons.add('text');
                    feesValid = false;
                    break;
                }
                if (currency !== undefined && currency !== 'USD' || paid !== undefined && typeof paid !== 'boolean' || !values) {
                    reasons.add('shape');
                    feesValid = false;
                    break;
                }
                const projectedValues: string[] = [];
                for (const row of values) {
                    const value = clean(String(data(row, 'value') ?? ''), 80, true);
                    if (value === null) {
                        reasons.add('text');
                        feesValid = false;
                        break rules;
                    }
                    projectedValues.push(value);
                }
                fees.push({ name, description: describe(ruleDescription, 2048), frequency: describe(frequency, 80), unit: describe(unit, 80), computation: describe(computation, 80), values: projectedValues, currency: currency === undefined ? null : 'USD', paidAtHotel: paid === undefined ? null : paid as boolean });
            }
            const status: Summary['status'] = captured.length ? 'captured' : tally.offers ? 'uncorrelated' : 'absent', limit = 96 * 1024;
            const full: Rewards = { summary: summary(status), offers: captured, fees: status === 'captured' && feesValid ? fees : [] };
            if (size(full) <= limit)
                return full;
            const pure: Rewards = { summary: summary(status, true), offers: captured.map(offer => ({ ...offer, pointsCash: null })), fees: full.fees };
            if (wantsMixed && size(pure) <= limit)
                return pure;
            return { summary: summary('budget', wantsMixed), offers: [], fees: [] };
        };
        let rewards: Rewards;
        try {
            rewards = rewardPart();
        }
        catch {
            rewards = { summary: summary(wantsRewards ? 'error' : 'not-requested'), offers: [], fees: [] };
        }
        const unique = new Map<string, Quote>();
        for (const quote of projected) {
            const identity = JSON.stringify([quote.roomCode, quote.rateCode, quote.refundable]), prior = unique.get(identity);
            if (!prior || quote.stayTotalWithTaxes < prior.stayTotalWithTaxes)
                unique.set(identity, quote);
        }
        const quotes = [...unique.values()];
        quotes.sort((a, b) => a.stayTotalWithTaxes - b.stayTotalWithTaxes || a.roomName.localeCompare(b.roomName));
        const unavailable = (reward: Summary): IhgOffersPageResult => ({ status: 'unavailable', phase: progress, hotel: null, rewardSummary: wantsRewards ? reward : null });
        if (!quotes.length && rewards.summary.status !== 'captured')
            return unavailable(rewards.summary);
        const priced: IhgPricedHotel = { code: property.code, name: property.name, address: property.address, brand: property.brand, availability: property.availability, distanceKm: property.distanceKm, rating: null, roomLink: property.roomLink, quotes, rewards };
        // The 320 KiB total never reduces cash: an oversized result drops reward offers.
        if (size({ status: 'ready', phase: progress, hotel: priced, rewardSummary: rewards.summary }) > 320 * 1024 && rewards.offers.length) {
            const dropped: Rewards = { summary: summary('budget', wantsMixed), offers: [], fees: [] };
            if (!quotes.length)
                return unavailable(dropped.summary);
            priced.rewards = dropped;
        }
            return { status: 'ready', phase: progress, hotel: priced, rewardSummary: priced.rewards.summary };
    })();
}
