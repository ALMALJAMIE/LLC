# LLC: how changes reach production

Production is **https://llc2u.shop**, running on our own server with a self-hosted database.
The old Supabase cloud project is retired. Do not connect to it, and do not run SQL in any
Supabase dashboard or connector.

## Deploying
Push to the `main` branch. The server picks it up within about a minute and publishes it.
Work left on another branch or in an open pull request is NOT deployed: merge it into `main`.

## Database changes (tables, columns, adding, updating or deleting data)
- Add a NEW file `supabase/NNN_short_name.sql`, using the next free number (start at 025).
- Each file runs once, in number order, inside one transaction, after an automatic backup.
- Never edit a file that has already run: the edit is ignored. Fix things with a new file.
  (A file that FAILED has not run, so you may correct it and push again.)
- `supabase/schema.sql` is not run on the server.
- No `begin`/`commit`, no psql `\` commands.
- A new enum value can only be used from the following file.
- Enable row level security, with policies, on every new table.
- You cannot see the production data. Write `update` and `delete` with a precise `where`,
  safe to run without looking first.
- This repository is public: never put passwords, keys or people's personal data in a file.

## After every push
Wait about 3 minutes, then read https://llc2u.shop/deploy-status.json (or ask the user to).
Check that `commit` is your commit and `ok` is true. If it is false, `errors` says why;
the previous version of the site stays live.

## Do not change
Keep the two lines `export const SUPABASE_URL = ...` and `export const SUPABASE_KEY = ...`
in `src/lib/supabase.ts` as single lines: the server replaces them when it builds.
Edge functions in `supabase/functions/` are deployed automatically.
