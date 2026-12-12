# Sandprint demo

A small Next.js app to try Sandprint. It uses better-auth for accounts and PGlite, a Postgres that runs inside Node and saves to `.data`, so there is nothing to set up.

Try it in your browser, nothing to install:

[![Open in StackBlitz](https://developer.stackblitz.com/img/open_in_stackblitz.svg)](https://stackblitz.com/github/sandprint/sandprint/tree/main/examples/demo)

Or run it on your computer:

```bash
npm install
npm run dev
```

Open http://localhost:3000, then:

1. Make two accounts, for example in a normal and a private window.
2. In each, add a note, a wall post, a file and an invoice.
3. Click **Download my data** to see the export.
4. Delete one account with its password.

You land on the receipt page. Open **Database** to see what changed:

| Data | What Sandprint does |
| --- | --- |
| Sessions, sign-in accounts, notes | Deleted |
| Files | Deleted, and removed from `.data/uploads` |
| Wall posts | Kept, shown as "Deleted user" with the text removed |
| Invoices | Kept for tax, address and phone cleared |

The other account is not touched. The rules are in `src/sandprint.ts`.

Run `npm run reset` to start again with an empty database. The signing keys in `.data/keys.json` are made for this demo only; a real app keeps them in environment variables.
