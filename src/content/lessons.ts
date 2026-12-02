/**
 * src/content/lessons.ts — Eight plain-English educational lessons for the Learn tab (Stage P3).
 *
 * Rules enforced by unit tests:
 *  - Exactly 8 lessons matching the curriculum.
 *  - Each lesson body is at most 250 words.
 *  - Plain English, zero profit promises, zero fabricated external statistics.
 *  - Exactly 3 quiz questions per lesson.
 */

export interface LessonQuestion {
  id: string;
  prompt: string;
  options: string[];
  correctIndex: number;
  explanation: string;
}

export interface LessonItem {
  id: string;
  number: number;
  title: string;
  summary: string;
  paragraphs: string[];
  keyTakeaway: string;
  quiz: [LessonQuestion, LessonQuestion, LessonQuestion];
}

export const LESSON_MAX_WORDS = 250;

export function countLessonWords(lesson: LessonItem): number {
  const text = [
    lesson.title,
    lesson.summary,
    ...lesson.paragraphs,
    lesson.keyTakeaway,
  ].join(' ');
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  return tokens.length;
}

export const LESSONS: LessonItem[] = [
  {
    id: 'lesson-1-pips-and-points',
    number: 1,
    title: 'What a pip and a point are',
    summary: 'How price moves are measured across currency pairs, metals, and indices.',
    paragraphs: [
      'Before choosing a stop distance or trade size, you need to know the unit your chart uses to measure movement.',
      'For most major currency pairs such as EUR/USD or GBP/USD, one pip is 0.0001 (the fourth decimal place). Brokers often display a fifth decimal digit called a pipette or point, which equals one-tenth of a pip (0.00001).',
      'Pairs quoted in Japanese yen, such as USD/JPY, have larger numeric prices. On JPY pairs, one pip is 0.01 (the second decimal place), and the third decimal digit is a point (0.001).',
      'Spot gold (XAU/USD) and stock indices or crypto assets use different conventions. On gold, one pip is commonly 0.01 ($0.01 move per ounce). On crypto and indices, distance is usually measured in points or direct price units.',
      'Knowing the exact pip or point size prevents mistaking a 25-point move for a 25-pip move—a tenfold difference on five-decimal forex pairs.',
    ],
    keyTakeaway: 'Always check whether your stop distance is in pips, points, or raw price before sizing.',
    quiz: [
      {
        id: 'l1-q1',
        prompt: 'On EUR/USD, what price change equals 1 standard pip?',
        options: ['0.0001', '0.01', '0.00001'],
        correctIndex: 0,
        explanation: 'Standard non-JPY forex pairs measure 1 pip at the fourth decimal place (0.0001).',
      },
      {
        id: 'l1-q2',
        prompt: 'On USD/JPY, which decimal place represents 1 pip?',
        options: ['The fourth decimal (0.0001)', 'The second decimal (0.01)', 'The whole unit (1.0)'],
        correctIndex: 1,
        explanation: 'Yen-quoted pairs place 1 pip at 0.01 (the second decimal place).',
      },
      {
        id: 'l1-q3',
        prompt: 'Why does mixing up points (pipettes) and pips matter?',
        options: [
          'It changes the broker payout percentage',
          'It can make a stop distance ten times smaller or larger than intended',
          'It disables market weekend hours',
        ],
        correctIndex: 1,
        explanation: 'On 5-decimal forex pairs, 1 pip equals 10 points, so confusing them scales risk by 10x.',
      },
    ],
  },
  {
    id: 'lesson-2-position-sizing',
    number: 2,
    title: 'Position sizing in three steps',
    summary: 'How to calculate your exact lot size from your balance, risk %, and stop distance.',
    paragraphs: [
      'A consistent position size keeps a single stop-out from damaging your account, no matter how wide or narrow the chart stop is.',
      'Step 1: Decide your maximum money at risk. Multiply your account balance by your chosen risk percentage. On a $1,000 balance at 1% risk, your budget is $10.',
      'Step 2: Measure your stop-loss distance in price. Convert pips or points into price units—for instance, a 25-pip stop on EUR/USD is 0.0025.',
      'Step 3: Divide your risk budget by the money risked per 1.00 lot. For 1.00 standard forex lot (100,000 units), a 0.0025 move equals $250. Dividing $10 by $250 gives 0.04 lots.',
      'If your account balance is too small to afford the broker minimum of 0.01 lot at your chosen stop width, skip the trade instead of widening your risk.',
    ],
    keyTakeaway: 'Pick your risk budget first, measure the stop second, and let the formula set the lots.',
    quiz: [
      {
        id: 'l2-q1',
        prompt: 'What is your dollar risk budget on a $2,000 account risking 1%?',
        options: ['$2', '$20', '$200'],
        correctIndex: 1,
        explanation: '1% of $2,000 is $20.',
      },
      {
        id: 'l2-q2',
        prompt: 'What happens to your lot size if you double your stop-loss distance while keeping risk fixed at 1%?',
        options: ['Lot size doubles', 'Lot size stays the same', 'Lot size cuts in half'],
        correctIndex: 2,
        explanation: 'A wider stop loses more per lot, so you trade half as many lots to keep dollar risk constant.',
      },
      {
        id: 'l2-q3',
        prompt: 'What should you do if 0.01 minimum lot already risks more than your account allows?',
        options: ['Increase leverage to force the trade', 'Skip the trade', 'Remove the stop loss'],
        correctIndex: 1,
        explanation: 'Taking a trade where the minimum lot exceeds your risk budget breaks capital protection.',
      },
    ],
  },
  {
    id: 'lesson-3-why-traders-lose',
    number: 3,
    title: 'Why most traders lose (costs, overtrading, emotion)',
    summary: 'The three mechanical and behavioural drags that erode trading accounts.',
    paragraphs: [
      'Even before price moves, every trade starts slightly behind because of transaction costs. Spreads, commissions, swaps, and fixed-payout broker margins act like friction on every entry and exit.',
      'Overtrading multiplies that friction. Entering dozens of marginal setups in quiet or choppy hours pays the spread repeatedly without a clear structural reason. A higher volume of trades does not create an edge; it only increases total cost paid.',
      'Emotion turns small normal losses into large account drawdowns. After two or three losses in a row, it is tempting to double the stake to win it back quickly, move a stop loss further away, or ignore market conditions.',
      'Treating every session calmly—checking conditions first, sizing strictly, and stepping away after consecutive losses—removes these unforced errors.',
    ],
    keyTakeaway: 'Transaction costs, unnecessary frequency, and emotional sizing hurt accounts faster than market noise.',
    quiz: [
      {
        id: 'l3-q1',
        prompt: 'What effect does overtrading have on transaction costs?',
        options: [
          'It lowers the spread per trade automatically',
          'It multiplies total spread and payout costs paid across the session',
          'It removes rollover fees',
        ],
        correctIndex: 1,
        explanation: 'Every extra trade pays the spread or payout disadvantage again, increasing total drag.',
      },
      {
        id: 'l3-q2',
        prompt: 'What is "revenge trading" after a losing streak?',
        options: [
          'Pausing to review your journal',
          'Increasing size or forcing trades emotionally to recover losses quickly',
          'Reducing risk to 0.5%',
        ],
        correctIndex: 1,
        explanation: 'Chasing losses with larger stakes or weak setups turns small drawdowns into severe ones.',
      },
      {
        id: 'l3-q3',
        prompt: 'Why is moving a stop loss further away mid-trade dangerous?',
        options: [
          'It increases your dollar loss beyond your planned budget',
          'It guarantees the trade reverses in your favor',
          'It speeds up broker execution',
        ],
        correctIndex: 0,
        explanation: 'Widening a stop after entry breaks the original risk calculation and exposes more capital.',
      },
    ],
  },
  {
    id: 'lesson-4-breakeven-and-payouts',
    number: 4,
    title: 'Break-even win rate and payouts',
    summary: 'Understanding asymmetric payouts and why 50% wins is rarely enough.',
    paragraphs: [
      'In fixed-odds or binary contracts, you risk 100% of your stake if you lose, while a win pays a fixed percentage such as 80%, 85%, or 90%.',
      'Because wins pay less than losses cost, winning half the time loses money. The break-even win rate formula is 1 divided by (1 + payout ratio).',
      'At an 85% payout, 1 / 1.85 equals about 54.05%. You need to win strictly more than that break-even threshold over time just to avoid shrinking your balance. The Binary Stake Planner in the Risk Toolkit computes exact break-even rates and expected value per $1 staked for any payout.',
      'For MT5 spot/CFD trades, break-even depends on reward-to-risk ratio plus spread costs: a 2:1 reward-to-risk target needs fewer wins to break even than a 1:1 target, provided stops are respected.',
    ],
    keyTakeaway: 'Always compare your realistic win rate and costs against the mathematical break-even line.',
    quiz: [
      {
        id: 'l4-q1',
        prompt: 'Which formula gives the break-even win rate for a fixed-payout contract?',
        options: ['payout / 2', '1 / (1 + payout ratio)', '1 - payout ratio'],
        correctIndex: 1,
        explanation: 'Dividing 1 by (1 + payout ratio) balances average win payout against 100% stake loss.',
      },
      {
        id: 'l4-q2',
        prompt: 'If a binary contract offers an 85% payout and you win 50% of trades, what happens over time?',
        options: [
          'You break even',
          'You lose money on average because 50% is below 54.05%',
          'You double your account every month',
        ],
        correctIndex: 1,
        explanation: 'At 85% payout, 50% wins leaves an average loss of about 7.5 cents per $1 staked.',
      },
      {
        id: 'l4-q3',
        prompt: 'What happens to the break-even win rate when the broker lowers the payout from 90% to 75%?',
        options: [
          'The required win rate rises (harder to break even)',
          'The required win rate drops',
          'It stays unchanged',
        ],
        correctIndex: 0,
        explanation: 'Lower payouts mean each win covers less of a full-stake loss, raising the break-even threshold.',
      },
    ],
  },
  {
    id: 'lesson-5-reading-market-briefing',
    number: 5,
    title: 'How to read the Market Briefing',
    summary: 'Using descriptive market state before deciding whether to inspect setups.',
    paragraphs: [
      'The Market Briefing is free and describes what the market is doing right now—it never predicts or recommends a trade.',
      'Start with the Conditions Gate at the top. If conditions are NOT ADVISED (for example due to a closed market, stale feed, high-impact news, or rollover), wait for a calmer window.',
      'Next, scan the Multi-Timeframe Trend table (M15, H1, H4, D1). When all four disagree, markets are often choppy; when they align, directional moves are clearer to follow.',
      'Check Volatility vs. 30-Day Normal and Key Levels (nearest support, resistance, and previous day high/low). This tells you whether price is stretching abnormally or sitting right against a barrier.',
      'Finally, read the Session Context and 24-Hour Events so a scheduled release does not catch an open position off guard.',
    ],
    keyTakeaway: 'Read conditions, trend agreement, key levels, and events to understand context without forcing a trade.',
    quiz: [
      {
        id: 'l5-q1',
        prompt: 'Does the Market Briefing predict future price direction or advise trades?',
        options: [
          'Yes, it guarantees winning setups',
          'No, it only describes current measurable market facts',
          'Only for VIP members',
        ],
        correctIndex: 1,
        explanation: 'The Market Briefing strictly summarizes measurable candles, volatility, levels, and events.',
      },
      {
        id: 'l5-q2',
        prompt: 'What does it usually indicate when M15, H1, H4, and D1 trends all point in different directions?',
        options: [
          'Mixed or choppy conditions across timeframes',
          'A guaranteed breakout',
          'Zero spread cost',
        ],
        correctIndex: 0,
        explanation: 'Timeframe disagreement flags conflicting short- and higher-timeframe momentum.',
      },
      {
        id: 'l5-q3',
        prompt: 'Why should you check the Upcoming High-Impact Events section?',
        options: [
          'To skip scheduled macro releases that can cause sudden spikes and wide spreads',
          'To increase leverage right before news',
          'To change your account currency',
        ],
        correctIndex: 0,
        explanation: 'Major news releases create unpredictable gaps and slippage around the announcement window.',
      },
    ],
  },
  {
    id: 'lesson-6-protecting-your-account',
    number: 6,
    title: 'Protecting your account (limits and the 1% rule)',
    summary: 'Setting hard daily and consecutive-loss limits so one bad day cannot end your trading.',
    paragraphs: [
      'Even a disciplined rule set experiences losing streaks purely by chance. Surviving those streaks depends on keeping each loss small and capping bad days early.',
      'The 1% rule limits risk on any single position to 1% of account balance (with 2% as a caution ceiling and 3% as a hard cap). Risking 1% gives an account room to withstand a ten-loss streak while keeping roughly 90% of starting capital intact.',
      'Pair single-trade sizing with two circuit breakers in the Risk Toolkit: a Daily Loss Limit (maximum losses or dollars lost in one UTC day) and a Loss-Streak Break (automatic pause after N losses in a row).',
      'When the Conditions Gate flags that either limit has been reached, step away until the next day or review your journal with a clear head.',
    ],
    keyTakeaway: 'Small risk per trade plus hard daily and streak limits protect your ability to return tomorrow.',
    quiz: [
      {
        id: 'l6-q1',
        prompt: 'Why is 1% per trade widely used as a default risk ceiling?',
        options: [
          'It leaves most capital intact even through an unavoidable losing streak',
          'It doubles payouts on every broker',
          'It eliminates all losing trades',
        ],
        correctIndex: 0,
        explanation: 'Small per-trade risk prevents any normal cluster of losses from crippling the account.',
      },
      {
        id: 'l6-q2',
        prompt: 'What happens inside the app when you hit your saved Daily Loss Limit?',
        options: [
          'The Conditions Gate flags NOT ADVISED so you pause scanning',
          'The app doubles your next lot size',
          'Your journal entries are deleted',
        ],
        correctIndex: 0,
        explanation: 'Both the Conditions Gate and Scanner read your saved limits and warn you to stop for the day.',
      },
      {
        id: 'l6-q3',
        prompt: 'What is the purpose of a Loss-Streak Break?',
        options: [
          'To force a cool-down pause after consecutive losses before emotions take over',
          'To hide losing trades from statistics',
          'To switch automatically to synthetic indices',
        ],
        correctIndex: 0,
        explanation: 'Stepping back after consecutive losses helps avoid tilt and overtrading.',
      },
    ],
  },
  {
    id: 'lesson-7-risks-of-binary-options',
    number: 7,
    title: 'Risks of binary options',
    summary: 'Short expiry noise, fixed-payout math, and why binary contracts carry elevated risk.',
    paragraphs: [
      'Binary or digital options carry structural disadvantages compared with flexible spot trades where you can manage stops and partial targets.',
      'First, payouts are asymmetric: you risk 100% of your stake to make 75% to 90% when right, and ties often count as losses or zero return depending on broker terms.',
      'Second, short expiries (1 to 5 minutes) are dominated by random tick noise and quote latency. A delay of two seconds or a tiny spread bump at expiry decides win or loss with no partial exit.',
      'Third, synthetic indices are generated by a random mathematical process—no indicator or chart pattern predicts random draws. Real historical tests also show binary options rarely clear the break-even bar after spreads. Treat the experimental scanner cautiously and never stake money you cannot afford to lose.',
    ],
    keyTakeaway: 'Asymmetric payouts, short-expiry noise, and zero partial management make binary options high-risk.',
    quiz: [
      {
        id: 'l7-q1',
        prompt: 'What makes short 1-minute to 5-minute binary expiries especially sensitive?',
        options: [
          'Random tick noise and feed latency near expiry can flip outcomes',
          'They have zero broker margin',
          'They always pay 100% return',
        ],
        correctIndex: 0,
        explanation: 'Over 60–300 seconds, tiny random ticks and quote timing outweigh chart structure.',
      },
      {
        id: 'l7-q2',
        prompt: 'Can chart indicators predict Deriv synthetic indices like Volatility 100?',
        options: [
          'Yes, during London session',
          'No, synthetic indices are generated by a random process',
          'Only with 5-minute expiries',
        ],
        correctIndex: 1,
        explanation: 'Synthetic indices are random by design, so historical patterns have no predictive power.',
      },
      {
        id: 'l7-q3',
        prompt: 'Unlike an MT5 position, what can you NOT normally set on a standard fixed-expiry binary contract?',
        options: [
          'A stake amount',
          'A flexible price-based stop loss and take profit R-multiple',
          'An asset symbol',
        ],
        correctIndex: 1,
        explanation: 'Binary contracts settle all-or-nothing at expiry rather than scaling out at R targets.',
      },
    ],
  },
  {
    id: 'lesson-8-keeping-a-journal',
    number: 8,
    title: 'Keeping a journal',
    summary: 'Recording entries, exits, R-multiples, and plan discipline to spot habits honestly.',
    paragraphs: [
      'Memory highlights big wins and forgets impulsive losses. A trade journal replaces guesswork with your own private record.',
      'After every closed trade, log six core facts: asset, platform, direction, stake or lot size, entry and exit price, and dollar result. When trading MT5 with a defined stop loss, also record your result in R (net profit or loss divided by initial 1R dollar risk).',
      'Equally important is the "followed plan" checkbox and a short note explaining why you took or closed the trade. Often a losing trade where you followed every rule is healthier than a lucky win where you doubled size.',
      'Review your journal stats by asset and longest losing streak every week. Your private journal stays visible only to you and helps uncover habits you can actually fix.',
    ],
    keyTakeaway: 'Track outcomes, R-multiples, and plan discipline honestly so decisions are guided by facts.',
    quiz: [
      {
        id: 'l8-q1',
        prompt: 'What does a +2.0R result mean in a trading journal?',
        options: [
          'You made twice your initial planned dollar risk on that trade',
          'You traded 2.0 standard lots',
          'You held the trade for 2 hours',
        ],
        correctIndex: 0,
        explanation: 'R-multiple measures profit or loss relative to your initial stop-loss dollar risk (1R).',
      },
      {
        id: 'l8-q2',
        prompt: 'Why should you track "followed plan" alongside profit and loss?',
        options: [
          'It separates good rule execution from lucky or impulsive outcomes',
          'It changes your broker leverage',
          'It posts your trades to the public performance ledger',
        ],
        correctIndex: 0,
        explanation: 'Evaluating rule adherence prevents bad habits from hiding behind occasional lucky wins.',
      },
      {
        id: 'l8-q3',
        prompt: 'Who can view your private Journal tab entries?',
        options: [
          'Everyone on the public /results page',
          'Only your own signed-in account',
          'Anonymous website visitors',
        ],
        correctIndex: 1,
        explanation: 'Journal rows are strictly protected per user and never feed public statistics.',
      },
    ],
  },
];
