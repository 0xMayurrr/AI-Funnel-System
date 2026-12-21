# Buildicy Team Workflow

## 3 Environments — What Each One Is

| Environment | Branch | Supabase Project | Command | Who Uses It |
|---|---|---|---|---|
| **Local** | any | None (fake in-memory data) | `npm run dev:local` | Everyone for UI work |
| **Staging** | `staging` | `rfwgsfbvjwgdshxjlohn` | `npm run dev:staging` | Team testing against real DB |
| **Production** | `main` | `rzihskquvwuyylusslws` | `npm run dev` | Live client-facing app |

---

## Simple Rule: Which Branch to Push To

- Working on a **new feature or fix**? → push to `staging`
- Feature is **tested and confirmed working**? → merge `staging` into `main`
- **Never push directly to `main`** unless it's an emergency hotfix

---

## Daily Workflow

### 1. Starting work
```sh
git checkout staging
git pull origin staging
npm run dev:local        # UI work (no real DB needed)
```

### 2. Testing against real database
```sh
npm run dev:staging      # connects to staging Supabase
```

### 3. Pushing your changes
```sh
git add .
git commit -m "feat: your change description"
git push origin staging
```

### 4. Releasing to production (only team lead does this)
```sh
git checkout main
git merge staging
git push origin main
```

---

## Environment Files (never commit these)

| File | Used By |
|---|---|
| `.env.local` | `npm run dev:local` — DEMO_MODE=true, no Supabase |
| `.env.staging` | `npm run dev:staging` — staging Supabase |
| `.env` | `npm run dev` — production Supabase |

These files are in `.gitignore` — they will never be pushed to GitHub. Each team member gets these files shared privately (e.g. via WhatsApp or Notion).

---

## First Time Setup (new team member)

```sh
git clone https://github.com/0xMayurrr/AI-Funnel-System.git
cd AI-Funnel-System
npm ci
# paste the .env.local and .env.staging files shared by team lead
npm run dev:local
```

---

## Supabase Bootstrap (staging DB setup — one time only)

1. Go to https://supabase.com/dashboard/project/rfwgsfbvjwgdshxjlohn/sql
2. Open `supabase_bootstrap.sql` from the repo root
3. Paste contents → click **Run**
4. Done — all tables, demo accounts, and seed data are created

---

## Demo Login Credentials

| Portal | URL | Email | Password |
|---|---|---|---|
| Agency Back Office | `/admin` | `admin@buildicy.com` | `Password123!` |
| Client Portal | `/` | `client@prestigerealty.com` | `Password123!` |
