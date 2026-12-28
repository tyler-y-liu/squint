# squint

Finds the layout mistakes your site has on screens you did not check: a button pushed below the fold, a timer lying on the heading, text cut off by its own card.

squint opens your site in a real browser, walks through it like a visitor, repeats the same walk at seven screen sizes from a small phone to a computer, and has Claude look at every photo. Each report then gets a second look in a fresh session, by a reviewer told to prove it wrong. What survives goes into one HTML page with the place outlined in red.

On the way it also notices things that are broken: a button that does nothing when pressed, a link to a missing page, a file that does not load, an error in the page's code.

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

One run is for one site. To have several in one report, run them one after another with the same `--out`.

If you do not have Chrome, run `npx playwright-core@1.64.0 install chromium` once. squint has only been run on macOS.

## What it costs

Every photo is one model call, plus some for walking and for checking what was found. With Claude Code this counts against your plan or API account. On my own sites a run mostly came to between $0.20 and $2 at list price; two very thorough ones came to about $5.50. The total is printed at the end.

To spend less, look at fewer sizes, walk a shorter way or set a limit:

```bash
npx github:tyler-y-liu/squint run mysite=https://example.com --sizes tiny,land --steps 10 --max-usd 1
```

`--quick` leaves out screens that closely resemble one already looked at. Tried on two old runs with many similar screens, it would have looked at 58% fewer photos and missed 3 of 12 problems, two of them small.

## Check a fix

```bash
npx github:tyler-y-liu/squint recheck runs/latest/mysite.json
```

This repeats the same walk at the same sizes and sorts the earlier problems into fixed, still there and could not be told. An earlier problem that was reported again but struck out on the second look, or got none, could not be told: it is not called fixed. Problems that were not there before are marked as new. Add `mysite=http://localhost:3000` to check another address, and `--only-old` to see to the old problems only, which costs less. The results go to `runs/recheck`.

## For a coding agent, or in CI

Next to `report.html` there is `report.md`: the same problems in words, each with the element it was seen on.

`--fail-on blocks` ends with exit code 3 when something gets in a visitor's way (`ugly` and `minor` are stricter). Things that are on purpose go into a text file, one plain sentence a line, given with `--ignore`:

```
# squint-ignore.txt
The close button floats over the table on purpose.
```

## Options

| Option | Default | |
|---|---|---|
| `--steps` | `30` | How many actions to take while walking the site |
| `--sizes` | all | Sizes to inspect besides the ordinary phone: `tiny`, `short`, `land`, `padp`, `padl`, `desk`. A site that must be held sideways has `lands`, `land`, `padl` and `desk`. |
| `--also` | | More to inspect: `wide` (a large computer screen), `bigtext` (text at 130% in the phone's settings), `dark`, `safari`. Each costs as much as another size. |
| `--quick` | | Leave out screens that resemble one already looked at |
| `--ignore` | | A text file with what is on purpose |
| `--fail-on` | | Exit with 3 for problems this bad or worse: `blocks`, `ugly`, `minor` |
| `--max-usd` | | Stop spending at about this list price. With Claude Code only. |
| `--out` | `runs/latest` | Where results go |
| `--walk` | | Repeat a saved walk (`<out>/<name>/walk.json`) instead of exploring. Use it to check a fix. |
| `--auth` | | A saved sign-in, see below |
| `--allow-post` | | An address that may be posted to, see below |
| `--lang` | `en` | Language of the report: `en` or `zh` |
| `--locale` | `en-US` | Browser language the site sees. Defaults to `zh-HK` with `--lang zh`, and to the saved walk's own language with `--walk`. |

The exit code is 0 when every photo was looked at and every report got its second look, 1 when something was missed or a recheck could not tell what became of an earlier problem (problems at sizes left out with `--sizes` among them), even where `--fail-on` would give 3, and 2 for wrong usage. Finding problems does not change it, unless you ask for that with `--fail-on`. A run stopped with Ctrl-C writes a report of what it knew by then.

## Pages behind a sign-in

```bash
npx github:tyler-y-liu/squint login https://app.example.com --auth auth.json
npx github:tyler-y-liu/squint run app=https://app.example.com --auth auth.json
```

The first command opens a window. Sign in there yourself, then press Enter in the terminal. squint does not see your password, but it keeps the session in `auth.json`, and **whoever has that file is signed in as you**. Keep it out of git, and use a test account if you can: the photos of what is behind the sign-in are sent to the model.

- Links that look like signing out are refused, and a run stops if the saved sign-in has expired.
- Some sites load their data with POST, GraphQL for one, and stay empty because squint refuses it. Allow that one address with `--allow-post /graphql` or `--allow-post https://api.example.com/graphql`. Anything the site can change through that address can then be changed.
- Some sign-in pages, Google's among them, may refuse a browser that is driven by a program. A sign-in that lives only in `sessionStorage` is not kept.

If the server itself asks for a password, in the small window of the browser, put it into the address:

```bash
npx github:tyler-y-liu/squint run app=https://user:password@staging.example.com
```

In a user name or password write `/` as `%2F`, `?` as `%3F`, `#` as `%23`, `@` as `%40` and `%` as `%25`. On a host whose name has no dot, such as `http://web:3000`, an `@` further on in the address has to be written as `%40` too, or it is taken for the end of a password. The password is sent to that one address only (the same scheme, host and port), and it is left out of the results, the output and what the model gets. `recheck` therefore needs it again: `squint recheck runs/latest/app.json app=https://user:password@staging.example.com`. Reports made by an earlier version may still hold it.

The rest of the address, everything after a `?` included, is in the report as you gave it. Do not use an address with a key or a token in it; sign in as described above instead.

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

## Broken things

- **A button or link that does nothing.** On the ordinary phone every press is watched for any answer at all: a change on the page, a sound, a request, something stored or opened. If there is none, squint presses again in a new session, and the second reviewer decides whether a visitor would have expected something.
- **Errors the browser reports:** links to pages that answer 404 or 500, pictures, scripts, styles, fonts and sounds that do not load, and uncaught errors in the page's code. No model is asked. An error is listed when it came up at two sizes or more; one seen once is mentioned under "Not covered".

Two more things are measured on every photographed screen and listed apart, because nobody judged them: controls under 24 px that sit right next to another one, and text with less than 3:1 contrast on a plain background.

What it cannot tell you:

- Whether a button does the *right* thing. If anything at all happens, squint takes it for an answer.
- Anything about controls drawn in a canvas. They are found by eye, so a miss would look like a dead button.
- Whether squint itself was the reason. It refuses to let the site save, so a silent button or a code error after a refused save is mentioned under "Not covered" and not counted.

I tried the dead-button check on four of my own sites by switching off one button at a time. It noticed 14 of 15; the one it missed was covered by a voice that started speaking on its own. With nothing switched off, it reported none. That is the first look only, on sites it was developed against.

## How accurate is it?

This part is about layout mistakes.

I tested it on 16 layout mistakes that had been fixed in my own websites. For each one squint followed the same fixed walk through the version before the fix and the version after it.

- **Found:** 15 of 16.
- **Missed:** a picture half covered by a patterned card back. It is missed every time, probably because it looks deliberate.
- **Fixed mistakes reported again:** none.
- **Other reports on the fixed versions:** 19. In 16 the problem was visible in the photo, though a few were slight. 3 were wrong or a matter of taste.
- **`recheck`:** on the unchanged versions it called all 28 earlier problems still there. On the fixed versions it called 11 of the 15 fixed; for the other 4 it named something that was still wrong at the same place, or that had moved.

Read these numbers with care:

- squint was developed against these same websites, so expect less on yours.
- All of it was done with Claude. Another model will score differently.
- This was done on phone and tablet sizes. The computer size, large text, dark mode and Safari have only been tried on one real site.
- The walks were fixed in advance. This measures whether it sees a mistake, not whether it finds its way to the screen.
- The expected answers were written down before the runs, but an AI assistant did the grading from the photos, not a person.
- The reports were written in Chinese. The English mode has the same instructions and has only been tried on the demo above.

## Limits

- Of a page longer than six screenfuls, six are looked at: the first four, and the two that measure worst. Up to 40 are measured.
- Of a screen with more than 80 buttons and links, the walk can choose only among the first 80. The report says how many others there were and names up to 12 of them, not counting those that share a name with one it could choose.
- Pages embedded from another host, such as a map or a video, are not loaded. A grey area takes their place, and the report names the hosts.
- Anything that needs saving to a server will fail, because writes are refused.
- It emulates phones and tablets in Chromium. `--also safari` uses WebKit, which is close to Safari but not the same as an iPhone. It needs `npx playwright-core@1.64.0 install webkit` once.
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
