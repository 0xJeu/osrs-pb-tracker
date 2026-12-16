# TFA personal records: scoreboard and Adventure Log sync

Status: requirements for Steph to review, not an implemented capture feature.
This document changes no runtime behavior, database records, or deployments.

## Why the current page has only one time

The merged [TFA support PR #81](https://github.com/0xJeu/osrs-pb-tracker/pull/81)
allows RuneLite's single `fractured archive` chat personal-best key. Its PR
description explicitly says there are no team-size/mode variants in that key.
It does not provide the full personal scoreboard records listed below. This
describes the merged code, not any unpublished scoreboard work.

## Required collection sources

**Sync the player's personal completion times directly from the in-game
Alliance records scoreboard and Adventure Log, not only RuneLite's chat PB.**

- **Scoreboard:** read the Alliance records board in the TFA lobby (window title
  **Alliance Log**). Read **Completion Time** cells from the **Personal column**,
  paired with the selected Overall/encounter section and each team-size row.
  Personal is a column, not a tab. Never use Global, Global Today, World Today,
  party run splits, or the wiki's published global record values as player PBs.
- **Adventure Log:** support direct personal-record capture wherever the game
  actually exposes TFA records there. Validate that the log belongs to the
  logged-in player. Only populate a size/encounter record when its labels
  explicitly identify that measurement. Verify actual TFA log availability,
  wording, precision and widget layout in game; this document does not claim
  that the log exposes all 72 records. If a record has no size/encounter labels,
  keep it separate as legacy/unclassified overall data. Do not infer missing
  labels or copy one time across multiple team sizes.
- The similarly named narrative inventory Alliance log is not a substitute for
  the records scoreboard or a verified personal-record entry.
- If both sources expose the same labelled record, map them to the same key
  and retain the fastest valid personal time, rather than creating duplicates.

Capture when the board/log opens and its content becomes available. Handle
section changes and scrolling without requiring another kill. Persist captures
per account/RS profile so manual bulk sync and login sync include them; respect
the auto-sync setting. A player can only upload records actually read and owned
by that player, not arbitrary entries discovered in another player's log.

## Full tracking matrix

Every row needs separate personal records for **1, 2, 3, 4, 5, 6, 7 and 8
players**, not just solo and not a single best across all sizes.

| Scoreboard section | Team sizes to track |
| --- | --- |
| Overall — full raid completion | 1, 2, 3, 4, 5, 6, 7, 8 |
| Archive Guardian | 1, 2, 3, 4, 5, 6, 7, 8 |
| Ezekiel | 1, 2, 3, 4, 5, 6, 7, 8 |
| Bork and the Smorks | 1, 2, 3, 4, 5, 6, 7, 8 |
| Moia | 1, 2, 3, 4, 5, 6, 7, 8 |
| Dreadnoth the Jellied | 1, 2, 3, 4, 5, 6, 7, 8 |
| The Dagon'hai | 1, 2, 3, 4, 5, 6, 7, 8 |
| Xarth | 1, 2, 3, 4, 5, 6, 7, 8 |
| Ocellus | 1, 2, 3, 4, 5, 6, 7, 8 |

That is **9 sections x 8 sizes = 72 possible personal completion records**.
Missing records must stay missing; never manufacture 72 PBs for every player.
These encounters belong under TFA, not eight new standalone boss categories.
Do not add invented difficulty modes or Room/Overall timing variants that the
source does not expose.

## Shared data and display contract to agree before implementation

Preserve the currently deployed `fractured archive` identity and its icon,
alias and styling. The agreed grammar is:

```text
fractured archive - fastest overall (<size>)
fractured archive - <encounter> - fastest overall (<size>)
```

Here `<size>` is `solo` or `N players` with `N` exactly 2–8, matching the
existing Nightmare team-size keys, and `<encounter>` is one of the eight labels
in the matrix, normalized consistently. Examples:

```text
fractured archive - fastest overall (solo)
fractured archive - fastest overall (8 players)
fractured archive - archive guardian - fastest overall (2 players)
fractured archive - ocellus - fastest overall (8 players)
```

(Decided 2026-12-16 by Steph: `solo` / `N players`, replacing the earlier
proposed `(N player)` grammar.)

Use the exact same normalization in the plugin, backend and frontend. Store
numeric seconds without dropping the fractional precision supplied by the game.
Skip dashes, blanks, counters, invalid values and ambiguous/rounded displays
that cannot safely represent the precise PB. Practice completion counts are not
personal completion times and must not create records.

Keep the bare legacy chat key separate. Do not guess its team size, spread it
across the new buckets, or delete existing legitimate PBs during rollout.
Avoid a mixed `the fractured archive` / `fractured archive` namespace; the
earlier local experiment used the former, but that code is not included here.

Website and sidebar: one TFA raid entry, then an **Overall / encounter** selector
and **Solo / Duo / Trio / 4-Man / 5-Man / 6-Man / 7-Man / 8-Man** choices. Overall
means the full raid, not Normal difficulty. Player lookup and leaderboard rows
must retain the same encounter/size identity. A fast encounter time must never
replace the full raid summary or answer an overall `!pbr tfa` lookup.

## Review and acceptance checklist

- [ ] Confirm the real populated scoreboard widgets, section labels, Personal
      column and time format in game; include rows 6–8 after scrolling.
- [ ] Check which TFA records the Adventure Log really provides, confirm log
      ownership, and map only explicitly labelled personal measurements.
- [ ] Parser fixtures cover all 72 keys and distinguish Personal values from
      deliberately faster global/daily values. Missing or ambiguous layout
      fails closed; counters, practice counts and dashes never upload.
- [ ] Account switching does not mix PB caches; auto-sync off still allows a
      later manual bulk sync of captured records.
- [ ] Backend validation accepts the agreed keys; sync -> storage -> player
      lookup -> leaderboard read-back retains fractions, encounter and size.
- [ ] Website and sidebar show one TFA entry with the correct selectors; no
      duplicate namespaces and no cross-encounter or cross-size comparisons.
- [ ] Compare actual local capture with a populated Personal scoreboard and
      Adventure Log where supported before publishing. Unit tests alone do
      not establish successful in-game capture.

## Evidence and boundaries

The [OSRS Wiki Alliance records page](https://oldschool.runescape.wiki/w/Alliance_records)
and its [interface screenshot](https://oldschool.runescape.wiki/w/File:Alliance_records_interface.png)
document the section/size matrix and Personal/global column distinction
(checked December 15, 2026). The article's numerical tables are **global**
records, not sample player PBs. The screenshot does not establish dynamic
widget child indices or Adventure Log coverage.

The collector lives in the separate
[pb-tracker-sync repository](https://github.com/0xJeu/pb-tracker-sync). Runtime
implementation will require coordinated plugin and website/backend changes.
This requirements PR neither replaces Steph's work nor imports the older,
unverified local TFA parser, preview fixtures, or test server. It includes no
live data cleanup, migrations or deployment action.
