# Buildicy — Team Git & Environment Rules

## Branches

| Branch | Purpose | Deploys To | Supabase |
|--------|---------|------------|---------|
| `main` | Production — real clients | Production URL | rzihskquvwuyylusslws |
| `staging` | Team testing — before going live | Staging URL | rfwgsfbvjwgdshxjlohn |
| `feature/*` | Your individual work | Local only | None (demo mode) |

---

## Rules — Read This Before You Push Anything

1. **NEVER push directly to `main`** — only the lead dev merges to main
2. **Always branch off `staging`** for new features
3. **Test on staging first** — if it works on staging, it goes to main
4. **Never put real client data in staging** — use test data only

---

## Your Daily Workflow

### Starting a new feature
```bash
git checkout staging
git pull origin staging
git checkout -b feature/your-feature-name
```

### Running locally (no Supabase needed)
```bash
npm run dev:local
# DEMO_MODE=true — fake data, works offline
```

### Running against staging Supabase (real DB test)
```bash
npm run dev:staging
# Uses .env.staging — rfwgsfbvjwgdshxjlohn Supabase
```

### When your feature is ready
```bash
git add .
git commit -m "feat: describe what you built"
git push origin feature/your-feature-name
# Then open a Pull Request → staging branch on GitHub
```

### Lead dev only — pushing to production
```bash
git checkout staging
git pull origin staging
# test everything works
git checkout main
git merge staging
git push origin main
```

---

## Environment Commands

| Command | What it does |
|---------|-------------|
| `npm run dev:local` | Local dev, DEMO_MODE=true, no Supabase |
| `npm run dev:staging` | Local dev, hits staging Supabase |
| `npm run dev` | Local dev, hits PRODUCTION Supabase ⚠️ |
| `npm run start:staging` | Start API with staging env |

> ⚠️ `npm run dev` hits production DB — only lead dev should use this

---

## If You Break Staging

That's fine — staging is meant to be broken.

Just reset it:
1. Go to staging Supabase SQL editor
2. Run `supabase_bootstrap.sql` again
3. Everything resets to clean test data

---

## Contacts

- Production issues → ping lead dev immediately
- Staging issues → fix it yourself, it's fine
