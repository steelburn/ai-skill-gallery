/**
 * Category index: one category per catalog item.
 *
 * Two kinds of evidence, in this order:
 *
 *   1. The source states it. `agenticskills.io` prints a `BreadcrumbList` with a `/category/<slug>`
 *      entry on every detail page, so those items are categorised upstream and we keep that —
 *      through `CATEGORY_ALIASES`, because the source retired half of its slugs without updating
 *      the item pages (25 items still say `databases`, a page that now 404s; the browsable
 *      category is `database`). The live taxonomy is the 15 entries below: those are the pages
 *      that actually exist, and the ones a user sees in the site's own sidebar.
 *   2. Nothing usable upstream. `skills.sh` has no per-item taxonomy — its `/topic/<slug>` pages
 *      are editorial landing pages covering ~90 of 20 000 skills — so the category is derived
 *      here from the name, repo, summary and description with a fixed, word-boundary keyword
 *      table.
 *
 * The table is intentionally boring: no model, no randomness, no I/O. The same item always lands
 * in the same category, so a snapshot is reproducible and a diff between snapshots means the
 * upstream content changed, not that the classifier rolled differently.
 *
 * Ids mirror the upstream taxonomy so the UI can show one list for both sources; `other` is the
 * explicit "the rules did not recognise this" bucket and is reported by `verify` instead of being
 * hidden. The raw upstream slug is kept on the item as `sourceCategory`, so nothing is lost when
 * a retired slug has to be folded into a live one.
 */

/** @typedef {'design'|'web-development'|'backend'|'testing'|'marketing'|'seo'|'devops'|'ai-ml'|'data-science'|'productivity'|'documents'|'security'|'database'|'mobile'|'agents'|'other'} CategoryId */

/**
 * @typedef {object} Category
 * @property {CategoryId} id
 * @property {string} label
 * @property {string[]} keywords  single words or short phrases, matched on word boundaries
 */

/** @type {Category[]} */
export const CATEGORIES = [
  {
    id: 'design',
    label: 'Design & UI/UX',
    keywords: [
      'design', 'designer', 'design-system', 'ux', 'ui', 'uiux', 'figma', 'sketch', 'wireframe', 'prototype',
      'typography', 'font', 'palette', 'color', 'colour', 'brand', 'branding', 'logo', 'illustration', 'icon',
      'animation', 'motion', 'css-art', 'layout', 'visual', 'styleguide', 'accessibility', 'a11y', 'wireframing',
      'poster', 'graphic', 'visual-identity', 'design-token',
    ],
  },
  {
    id: 'web-development',
    label: 'Web Development',
    keywords: [
      'react', 'reactjs', 'nextjs', 'next', 'vue', 'nuxt', 'svelte', 'sveltekit', 'angular', 'astro', 'remix',
      'solid', 'qwik', 'tailwind', 'tailwindcss', 'css', 'scss', 'sass', 'html', 'frontend', 'front-end', 'jsx',
      'tsx', 'vite', 'webpack', 'turbopack', 'dom', 'shadcn', 'component', 'component-library', 'storybook',
      'web', 'webapp', 'web-app', 'website', 'landing-page', 'spa', 'pwa', 'browser', 'javascript', 'typescript',
      'jquery', 'htmx', 'alpinejs', 'responsive', 'viewport', 'hydration', 'ssr', 'web-component', 'webgl',
      'canvas', 'threejs', 'three-js', 'd3', 'animation-library', 'form', 'validation', 'router',
    ],
  },
  {
    id: 'backend',
    label: 'Backend & APIs',
    keywords: [
      'api', 'apis', 'rest', 'restful', 'graphql', 'grpc', 'openapi', 'swagger', 'webhook', 'webhooks',
      'microservice', 'microservices', 'django', 'flask', 'fastapi', 'rails', 'ruby-on-rails', 'laravel', 'symfony',
      'express', 'nestjs', 'koa', 'hono', 'spring', 'springboot', 'dotnet', 'aspnet', 'phoenix', 'elixir', 'golang',
      'endpoint', 'middleware', 'queue', 'kafka', 'rabbitmq', 'sqs', 'bullmq', 'celery', 'cron', 'job-queue',
      'websocket', 'socket', 'rpc', 'backend', 'back-end', 'saas', 'multi-tenant', 'session', 'caching',
      'reverse-proxy', 'rate-limit', 'idempotency',
    ],
  },
  {
    id: 'testing',
    label: 'Code Quality & Testing',
    keywords: [
      'test', 'tests', 'testing', 'tdd', 'bdd', 'e2e', 'end-to-end', 'unit-test', 'integration-test', 'playwright',
      'cypress', 'vitest', 'jest', 'pytest', 'mocha', 'junit', 'phpunit', 'rspec', 'selenium', 'appium', 'coverage',
      'qa', 'flaky', 'fixture', 'mock', 'mocking', 'stub', 'assertion', 'regression', 'snapshot-test', 'linter',
      'test-runner', 'smoke-test', 'load-test', 'k6', 'locust', 'fuzz', 'mutation-testing', 'visual-regression',
      'bug', 'bugs', 'bugfix', 'bug-fix', 'debug', 'debugging', 'root-cause', 'static-analysis', 'verify',
    ],
  },
  {
    id: 'marketing',
    label: 'Content & Marketing',
    keywords: [
      'marketing', 'growth', 'campaign', 'copywriting', 'copy', 'ad', 'ads', 'advertising', 'google-ads',
      'meta-ads', 'social', 'social-media', 'twitter', 'linkedin', 'instagram', 'tiktok', 'reddit', 'newsletter',
      'email-marketing', 'crm', 'hubspot', 'salesforce', 'funnel', 'conversion', 'cta', 'landing-copy', 'launch',
      'product-launch', 'positioning', 'audience', 'influencer', 'affiliate', 'brand-voice', 'pr', 'devrel',
      'community', 'engagement', 'referral', 'lead', 'leads', 'pricing-page', 'storytelling',
      'video', 'videos', 'youtube', 'shorts', 'reels', 'podcast', 'tiktok-video', 'thumbnail', 'seo-title',
    ],
  },
  {
    id: 'seo',
    label: 'SEO & Growth',
    keywords: [
      'seo', 'serp', 'serps', 'keyword-research', 'backlink', 'backlinks', 'schema-markup', 'structured-data',
      'robots-txt', 'sitemap', 'search-console', 'ahrefs', 'semrush', 'organic-traffic', 'on-page', 'off-page',
      'cannibalization', 'meta-description', 'local-seo', 'link-building', 'rank-tracking', 'core-web-vitals',
    ],
  },
  {
    id: 'devops',
    label: 'DevOps & Infrastructure',
    keywords: [
      'devops', 'docker', 'dockerfile', 'container', 'kubernetes', 'k8s', 'helm', 'terraform', 'pulumi',
      'cloudformation', 'ansible', 'ci', 'cd', 'ci-cd', 'github-actions', 'gitlab-ci', 'jenkins', 'pipeline',
      'deploy', 'deployment', 'release', 'rollout', 'canary', 'blue-green', 'infrastructure', 'iac', 'aws',
      'gcp', 'azure', 'cloudflare', 'vercel', 'netlify', 'fly-io', 'nginx', 'traefik', 'linux', 'ubuntu', 'ubuntu-server',
      'bash', 'shell', 'systemd', 'monitoring', 'observability', 'logging', 'prometheus', 'grafana', 'datadog',
      'sentry', 'alerting', 'sre', 'incident', 'on-call', 'uptime', 'scaling', 'load-balancer', 'gitops', 'serverless',
      'lambda', 'cost', 'finops', 'backup', 'restore', 'uptime-check',
    ],
  },
  {
    id: 'ai-ml',
    label: 'AI/ML Development',
    keywords: [
      'prompt', 'prompts', 'prompting', 'prompt-engineering', 'rag', 'retrieval', 'embedding', 'embeddings',
      'vector', 'fine-tuning', 'finetune', 'lora', 'transformer', 'inference', 'tokenizer', 'machine-learning',
      'ml', 'deep-learning', 'neural', 'model', 'models', 'diffusion', 'image-generation', 'text-to-image',
      'text-to-speech', 'speech-to-text', 'tts', 'asr', 'whisper', 'computer-vision', 'ocr', 'classification',
      'dataset', 'eval', 'evals', 'hallucination', 'guardrails', 'langchain', 'llamaindex',
      'semantic-search',
    ],
  },
  {
    id: 'data-science',
    label: 'Data Science',
    keywords: [
      'data', 'dataset', 'analytics', 'pandas', 'numpy', 'polars', 'jupyter', 'notebook', 'dataframe', 'statistics',
      'statistical', 'visualization', 'visualisation', 'chart', 'charts', 'plot', 'matplotlib', 'plotly', 'ggplot',
      'etl', 'elt', 'dbt', 'warehouse', 'snowflake', 'bigquery', 'redshift', 'duckdb', 'spark', 'airflow', 'dagster',
      'csv', 'parquet', 'bi', 'dashboard', 'dashboards', 'metric', 'metrics', 'kpi', 'forecast', 'regression',
      'clustering', 'a-b-test', 'ab-testing', 'experimentation', 'excel-model', 'data-quality', 'data-pipeline',
      'scraping', 'scraper', 'crawler',
    ],
  },
  {
    id: 'productivity',
    label: 'Productivity',
    keywords: [
      'productivity', 'workflow', 'workflows', 'task', 'tasks', 'todo', 'note', 'notes', 'note-taking', 'calendar',
      'meeting', 'meetings', 'summarize', 'summarization', 'minutes', 'email', 'inbox', 'slack', 'discord',
      'notion', 'obsidian', 'evernote', 'gtd', 'planning', 'plan', 'checklist', 'time-management', 'scheduling',
      'reminder', 'journal', 'habit', 'automation', 'automate', 'zapier', 'n8n', 'shortcut', 'template',
      'knowledge-base', 'second-brain', 'memory', 'focus', 'pomodoro', 'standup', 'retrospective', 'okr',
      'roadmap', 'issue', 'jira', 'linear', 'trello', 'asana', 'clickup', 'project-management', 'delegation',
      'sprint', 'agile', 'scrum', 'backlog', 'epic', 'user-story', 'product-manager', 'prd', 'competitive-analysis',
      'strategy', 'spec', 'specs',
      'research', 'brainstorm', 'brainstorming', 'decision', 'writing', 'editing', 'translation', 'transcribe',
      'transcription', 'voice', 'dictation', 'reading', 'learning', 'flashcard', 'interview', 'resume', 'cv',
      'job-search', 'negotiation', 'feedback', 'review', 'code-review', 'git', 'git-workflow', 'commit',
      'changelog', 'documentation-writing', 'onboarding', 'personal', 'life', 'health', 'fitness', 'budget',
      'finance', 'accounting', 'invoice', 'legal', 'travel', 'recipe', 'cooking', 'shopping', 'home',
    ],
  },
  {
    id: 'documents',
    label: 'Document Creation',
    keywords: [
      'document', 'documents', 'doc', 'docs', 'pdf', 'pdfs', 'docx', 'word', 'xlsx', 'xls', 'pptx', 'powerpoint',
      'slide', 'slides', 'deck', 'presentation', 'spreadsheet', 'markdown', 'mdx', 'latex', 'tex', 'epub',
      'invoice-generator', 'report', 'reports', 'whitepaper', 'contract', 'proposal', 'form-fill', 'signature',
      'typesetting', 'pandoc', 'conversion', 'convert', 'ocr-document', 'table-of-contents', 'redline',
      'readme', 'readmes', 'wiki', 'manual', 'handbook', 'changelog-generator', 'documentation-site',
    ],
  },
  {
    id: 'security',
    label: 'Security',
    keywords: [
      'security', 'secure', 'auth', 'authentication', 'authorization', 'oauth', 'oauth2', 'oidc', 'saml', 'jwt',
      'session-security', 'passkey', 'webauthn', '2fa', 'mfa', 'pentest', 'penetration', 'vulnerability',
      'vulnerabilities', 'cve', 'exploit', 'malware', 'ransomware', 'phishing', 'threat', 'threat-model',
      'encryption', 'cryptography', 'crypto', 'secret', 'secrets', 'credential', 'credentials', 'vault', 'sast',
      'dast', 'xss', 'csrf', 'sqli', 'injection', 'zero-trust', 'firewall', 'iam', 'rbac', 'least-privilege',
      'hardening', 'forensics', 'compliance', 'audit-log', 'security-audit', 'access-review', 'soc2', 'gdpr',
      'hipaa', 'privacy', 'pii', 'red-team',
      'bug-bounty', 'supply-chain', 'sbom', 'dependency-scan', 'secret-scanning', 'sandbox', 'hazmat',
    ],
  },
  {
    id: 'database',
    label: 'Database',
    keywords: [
      'database', 'databases', 'db', 'sql', 'nosql', 'postgres', 'postgresql', 'mysql', 'mariadb', 'sqlite',
      'mongo', 'mongodb', 'redis', 'valkey', 'elasticsearch', 'opensearch', 'clickhouse', 'cassandra', 'dynamodb',
      'firestore', 'supabase', 'neon', 'planetscale', 'turso', 'prisma', 'drizzle', 'typeorm', 'sequelize',
      'knex', 'migration', 'migrations', 'schema', 'db-index', 'index-tuning', 'query-optimization',
      'entity-framework', 'ef-core', 'sqlalchemy', 'alembic', 'drizzle-kit', 'data-modeling',
      'orm', 'pgvector', 'vector-database', 'acid', 'transaction', 'transactions', 'replication', 'sharding',
      'cron-job', 'seed', 'seeding', 'rls', 'row-level-security',
    ],
  },
  {
    id: 'mobile',
    label: 'Mobile Development',
    keywords: [
      'mobile', 'ios', 'iphone', 'ipad', 'android', 'swift', 'swiftui', 'objective-c', 'kotlin', 'kotlin-multiplatform',
      'flutter', 'dart', 'react-native', 'expo', 'xcode', 'gradle', 'capacitor', 'ionic', 'app-store',
      'play-store', 'jetpack', 'jetpack-compose', 'push-notification', 'push-notifications', 'apns', 'fcm',
      'deep-link', 'deep-linking', 'tablet', 'wearable', 'watchos', 'widget-kit', 'mobile-app',
    ],
  },
  {
    id: 'agents',
    label: 'Agent Architecture',
    keywords: [
      'agent', 'agents', 'agentic', 'subagent', 'subagents', 'multi-agent', 'swarm', 'orchestration', 'orchestrator',
      'handoff', 'tool-use', 'tool-calling', 'function-calling', 'autonomous', 'crew', 'crewai', 'langgraph',
      'skill-creator', 'skill-builder', 'skill-authoring', 'slash-command',
      'system-prompt', 'context-engineering', 'planning-agent',
      'browser-agent', 'computer-use', 'workflow-agent', 'agent-skill', 'agent-team', 'multi-agent-system',
    ],
  },
];

/** The bucket for "the rules recognised nothing". Always present, never hidden. */
export const OTHER_ID = /** @type {CategoryId} */ ('other');

/**
 * Upstream slugs that no longer have a page on the source site, folded into the live category
 * that means the same thing.
 *
 * `agenticskills.io` renamed or retired a set of categories but never reprinted the item pages, so
 * 143 of its 379 entries still name one of these. Mapping them keeps the sidebar equal to the 15
 * categories the site actually serves; the original slug is preserved as `sourceCategory`.
 *
 * @type {Record<string, CategoryId>}
 */
export const CATEGORY_ALIASES = {
  databases: 'database',
  analytics: 'data-science',
  'cloud-infrastructure': 'devops',
  'code-execution': 'devops',
  'file-storage': 'devops',
  communication: 'productivity',
  'knowledge-memory': 'productivity',
  finance: 'productivity',
  utilities: 'productivity',
  'crm-sales': 'marketing',
  'content-cms': 'web-development',
};

/** @type {Map<CategoryId, Category>} */
const BY_ID = new Map(CATEGORIES.map((category) => [category.id, category]));

/**
 * Turn a slug printed by a source into a category id, or `undefined` when it is not part of the
 * browsable taxonomy (a retired slug with no obvious successor, or the `official` publisher badge).
 *
 * @param {string} slug
 * @returns {CategoryId | undefined}
 */
export function canonicalCategoryId(slug) {
  const normalized = String(slug ?? '').trim().toLowerCase();
  if (!normalized) return undefined;
  if (BY_ID.has(/** @type {CategoryId} */ (normalized))) return /** @type {CategoryId} */ (normalized);
  return CATEGORY_ALIASES[normalized];
}

/** @param {string} id */
export function categoryLabel(id) {
  return BY_ID.get(/** @type {CategoryId} */ (id))?.label ?? 'Other';
}

/** @param {string} id */
export function isCategoryId(id) {
  return id === OTHER_ID || BY_ID.has(/** @type {CategoryId} */ (id));
}

/**
 * Field weights: a word in the *name* is a far better signal than the same word buried in a
 * paragraph, so a name hit outweighs a description hit several times over.
 *
 * @type {Record<string, number>}
 */
const FIELD_WEIGHT = { name: 4, slug: 4, repo: 2, tags: 3, summary: 2, description: 1 };

/**
 * Lowercase, collapse everything that is not a letter/digit into one space, so a keyword can be
 * matched on word boundaries by surrounding it with spaces. `node.js`, `c++` and `c#` survive.
 *
 * @param {string} value
 * @returns {string}
 */
export function normalizeText(value) {
  return ` ${String(value ?? '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([a-zA-Z])([0-9])/g, '$1 $2')
    .replace(/([0-9])([a-zA-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[^a-z0-9+#.]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()} `;
}

/**
 * Crude suffix stripping so `test`, `tests`, `testing` and `tested` all match one keyword.
 * Only applied to single words, and never below four characters (`testing` -> `test`).
 *
 * @param {string} word
 * @returns {string}
 */
export function stem(word) {
  if (word.length <= 4) return word;
  for (const suffix of ['ing', 'ed', 'es', 'er', 's']) {
    if (word.length - suffix.length >= 4 && word.endsWith(suffix)) return word.slice(0, -suffix.length);
  }
  return word;
}

/** @type {Map<CategoryId, { word: Set<string>, phrase: string[] }>} */
const MATCHERS = new Map(
  CATEGORIES.map((category) => {
    /** @type {Set<string>} */
    const word = new Set();
    /** @type {string[]} */
    const phrase = [];
    for (const keyword of category.keywords) {
      const normalized = normalizeText(keyword).trim();
      if (!normalized) continue;
      if (normalized.includes(' ')) phrase.push(` ${normalized} `);
      else word.add(stem(normalized));
    }
    return [category.id, { word, phrase }];
  }),
);

/**
 * Repo names are a weak signal polluted by ecosystem vocabulary: half the catalog lives in an
 * `…/agent-skills`, `…/plugins` or `…/awesome-copilot` repo, and scoring those tokens would put
 * every item of that repo in `agents`. They are stripped before the repo is scored at all.
 *
 * @type {Set<string>}
 */
const REPO_NOISE = new Set([
  'agent', 'agents', 'agentic', 'skill', 'skills', 'plugin', 'plugins', 'marketplace', 'awesome', 'ai',
  'claude', 'codex', 'cursor', 'code', 'tool', 'tools', 'tooling', 'kit', 'kits', 'collection',
  'collections', 'pack', 'packs', 'hub', 'dev', 'repo', 'official', 'mcp', 'prompt', 'prompts', 'llm',
  'llms', 'gpt', 'samples', 'examples', 'demo', 'demos', 'docs', 'cli', 'template', 'templates',
]);

/**
 * @param {string} value
 * @returns {string}
 */
function denoiseRepo(value) {
  const kept = normalizeText(value)
    .trim()
    .split(' ')
    .filter((token) => token && !REPO_NOISE.has(token));
  return ` ${kept.join(' ')} `;
}

/**
 * How many distinct keywords of each category appear in one normalized field.
 *
 * @param {string} normalized
 * @returns {Map<CategoryId, number>}
 */
function countHits(normalized) {
  /** @type {Map<CategoryId, number>} */
  const hits = new Map();
  if (!normalized.trim()) return hits;
  /** @type {Set<string>} */
  const stems = new Set(normalized.trim().split(' ').map(stem));
  for (const [id, matcher] of MATCHERS) {
    let count = 0;
    for (const candidate of stems) if (matcher.word.has(candidate)) count += 1;
    for (const phrase of matcher.phrase) if (normalized.includes(phrase)) count += 1;
    if (count) hits.set(id, count);
  }
  return hits;
}

/**
 * Tie-break order, most specific intent first. `ui-test` hits `design` (`ui`) and `testing`
 * (`test`) once each; the intent is obviously testing, so the more specific category wins a draw.
 * Catch-alls (`design`, `agents`, `productivity`) deliberately sit at the end.
 *
 * @type {CategoryId[]}
 */
const PRIORITY = /** @type {CategoryId[]} */ ([
  'testing',
  'security',
  'database',
  'mobile',
  'seo',
  'documents',
  'devops',
  'data-science',
  'ai-ml',
  'backend',
  'web-development',
  'marketing',
  'design',
  'agents',
  'productivity',
]);

/** Categories in tie-break order, so a draw resolves to the first entry here. */
const RANKED = PRIORITY.map((id) => BY_ID.get(id)).filter((category) => Boolean(category));

/**
 * Evidence tiers. The first tier that matches anything decides the category; the later ones are
 * only consulted when the earlier ones are silent.
 *
 * This is what keeps a keyword-stuffed paragraph from out-voting a name: `ads-plan` hits
 * `marketing` once in the name and `productivity` once in the name, so the tie-break decides it,
 * instead of the summary's many planning words deciding it for `productivity`.
 *
 * @type {string[][]}
 */
const TIERS = [['name', 'slug'], ['repo', 'summary', 'tags'], ['description']];

/** A field never contributes more than this, so one long paragraph cannot outweigh three fields. */
const HITS_CAP = 3;

/**
 * @param {Map<string, Map<CategoryId, number>>} byField
 * @param {string[]} fields
 * @returns {{ id: CategoryId, hits: number } | undefined}
 */
function rankAmong(byField, fields) {
  /** @type {Map<CategoryId, number>} */
  const totals = new Map();
  for (const field of fields) {
    const hits = byField.get(field);
    if (!hits) continue;
    for (const [id, count] of hits) totals.set(id, Math.max(totals.get(id) ?? 0, count));
  }
  let bestId = OTHER_ID;
  let bestCount = 0;
  for (const category of RANKED) {
    const count = totals.get(category.id) ?? 0;
    if (count > bestCount) {
      bestCount = count;
      bestId = category.id;
    }
  }
  return bestId === OTHER_ID ? undefined : { id: bestId, hits: bestCount };
}

/**
 * @typedef {object} CategorizeInput
 * @property {string} [name]
 * @property {string} [slug]
 * @property {string} [repo]
 * @property {string} [summary]
 * @property {string} [description]
 * @property {string[]} [tags]      upstream keywords, when the source prints them
 */

/**
 * Pick one category, or `other` when nothing matches. Deterministic: same input, same output, on
 * every platform and every run.
 *
 * @param {CategorizeInput} input
 * @returns {{ id: CategoryId, label: string, score: number }}
 */
export function categorize(input) {
  /** @type {Map<string, Map<CategoryId, number>>} */
  const byField = new Map();
  for (const field of ['name', 'slug', 'summary', 'description']) {
    const value = /** @type {Record<string, unknown>} */ (input)[field];
    if (typeof value === 'string') byField.set(field, countHits(normalizeText(value)));
  }
  if (typeof input.repo === 'string') byField.set('repo', countHits(denoiseRepo(input.repo)));
  if (input.tags?.length) byField.set('tags', countHits(normalizeText(input.tags.join(' '))));

  let winner;
  for (const tier of TIERS) {
    winner = rankAmong(byField, tier);
    if (winner) break;
  }
  if (!winner) return { id: OTHER_ID, label: categoryLabel(OTHER_ID), score: 0 };

  let score = 0;
  for (const [field, hits] of byField) {
    const count = hits.get(winner.id);
    if (count) score += (FIELD_WEIGHT[field] ?? 1) * Math.min(count, HITS_CAP);
  }
  return { id: winner.id, label: categoryLabel(winner.id), score };
}

export {};
