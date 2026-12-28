# squint

Finds the layout mistakes your site has on screens you did not check: a button pushed below the fold, a timer lying on the heading, text cut off by its own card.

squint opens your site in a real browser, walks through it like a visitor, repeats the same walk at six screen sizes, and has Claude look at every photo. Each report then gets a second look in a fresh session, by a reviewer told to prove it wrong. What survives goes into one HTML page with the place outlined in red.

```
$ npx github:tyler-y-liu/squint run tea=http://127.0.0.1:8931/ --steps 8
[tea 35s] walked 4 screens: Tea picker / Brewing timer / Enjoy result / About
[tea 61s] photographed 24 screens at 6 sizes
[tea 81s] 10 candidates
[tea 121s] done: 3 issues, 0 rejected, 0 unchecked, looked at 24/24 screens, 0 gaps, 43 calls, list price $1.21
  - [blocks] "It is ready" button is pushed below the screen (tiny, short, land)
  - [ugly] Timer pill covers the end of the brewing timer heading (ref, tiny, short)
  - [ugly] Brewing text spills out of the tea picker cards on tiny screens (tiny)
```

These are the results of a real run on a small demo page with three mistakes planted in it.

## Start

You need Node 22 or later, Google Chrome, and [Claude Code](https://code.claude.com) installed and signed in. (No Claude Code? See [Another model](#another-model).)

```bash
npx github:tyler-y-liu/squint run mysite=https://example.com
```

When it is done it prints where the report is: `runs/latest/report.html`.

If you do not have Chrome, run `npx playwright-core@1.64.0 install chromium` once. squint has only been run on macOS.

## What it costs

Every photo is one model call, plus some for walking and for checking what was found. With Claude Code this counts against your plan or API account. On my own sites a run mostly came to between $0.20 and $2 at list price; two very thorough ones came to about $5.50. The total is printed at the end.

To spend less, look at fewer sizes or walk a shorter way:

```bash
npx github:tyler-y-liu/squint run mysite=https://example.com --sizes tiny,land --steps 10
```

## Options

| Option | Default | |
|---|---|---|
| `--steps` | `30` | How many actions to take while walking the site |
| `--sizes` | all | Sizes to inspect besides the ordinary phone: `tiny`, `short`, `land`, `padp`, `padl`. A site that must be held sideways has `lands`, `land` and `padl`. |
| `--out` | `runs/latest` | Where results go |
| `--walk` | | Repeat a saved walk (`<out>/<name>/walk.json`) instead of exploring. Use it to check a fix. |
| `--auth` | | A saved sign-in, see below |
| `--allow-post` | | An address that may be posted to, see below |
| `--lang` | `en` | Language of the report: `en` or `zh` |
| `--locale` | `en-US` | Browser language the site sees. Defaults to `zh-HK` with `--lang zh`, and to the saved walk's own language with `--walk`. |

The exit code is 0 when every photo was looked at and every report got its second look, 1 when something was missed, and 2 for wrong usage. Finding problems does not change it.

## Pages behind a sign-in

```bash
npx github:tyler-y-liu/squint login https://app.example.com --auth auth.json
npx github:tyler-y-liu/squint run app=https://app.example.com --auth auth.json
```

The first command opens a window. Sign in there yourself, then press Enter in the terminal. squint does not see your password, but it keeps the session in `auth.json`, and **whoever has that file is signed in as you**. Keep it out of git, and use a test account if you can: the photos of what is behind the sign-in are sent to the model.

- Links that look like signing out are refused, and a run stops if the saved sign-in has expired.
- Some sites load their data with POST, GraphQL for one, and stay empty because squint refuses it. Allow that one address with `--allow-post /graphql` or `--allow-post https://api.example.com/graphql`. Anything the site can change through that address can then be changed.
- Some sign-in pages, Google's among them, may refuse a browser that is driven by a program. A sign-in that lives only in `sessionStorage` is not kept.

## Another model

Any service that speaks OpenAI's chat completions will do, if the model can look at images:

```bash
export SQUINT_API_URL=https://api.example.com/v1
export SQUINT_API_KEY=...
export SQUINT_MODEL=name-of-a-vision-model
```

`SQUINT_SMALL_MODEL` can name a cheaper one for finding the way through the site. With Claude Code, `SQUINT_MODEL` and `SQUINT_SMALL_MODEL` choose among the Claude models, and `SQUINT_CLAUDE` says where `claude` is if it is somewhere unusual.

The choice matters. An open vision model I tried on the demo page finished the run, but found one of the three planted mistakes.

## What it does to your site

It is built not to change anything. Every request other than GET and HEAD is refused unless you allow it, the page's WebSockets are closed, service workers and shared workers are off, and it does not leave the host you gave it. Two things still get through: a site that changes data on a plain GET, and a WebSocket opened inside a web worker. If your site does either, use a test copy.

The photos are sent to Claude, or to the service you chose, so do not point it at pages you may not share.

## How accurate is it?

I tested it on 16 layout mistakes that had been fixed in my own websites. For each one squint followed the same fixed walk through the version before the fix and the version after it.

- **Found:** 15 of 16. One of those is luck: repeated three times, it was reported once. Expect about 14.
- **Missed:** a picture half covered by a patterned card back. It was missed three times out of three, probably because it looks deliberate.
- **Fixed mistakes reported again:** none.
- **Other reports on the fixed versions:** 17. In 15 the problem was visible in the photo, though a few were very slight. 2 were wrong.

Read these numbers with care:

- squint was developed against these same websites, so expect less on yours.
- All of it was done with Claude. Another model will score differently.
- The walks were fixed in advance. This measures whether it sees a mistake, not whether it finds its way to the screen.
- The expected answers were written down before the runs, but an AI assistant did the grading from the photos, not a person.
- The reports were written in Chinese. The English mode has the same instructions and has only been tried on the demo above.

## Limits

- Only the first six screenfuls of a long page are looked at.
- Anything that needs saving to a server will fail, because writes are refused.
- It emulates phones and tablets in Chromium. Bugs that only Safari has will not show.
- The walk is chosen by a model, so two runs can visit different screens. The report lists what was not covered.

## Working on it

```bash
git clone https://github.com/tyler-y-liu/squint.git
cd squint
npm install
npm test
node src/cli.ts run mysite=https://example.com
```

Running from the source and the tests need Node 24.

## License

MIT
