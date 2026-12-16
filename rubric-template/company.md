---
layout: 1
ticker: {{TICKER}}
name: "{{NAME}}"
as_of: {{AS_OF}}
asset_class: {{ASSET_CLASS}}
fiscal_year_end: {{FISCAL_YEAR_END}}
currency: {{CURRENCY}}
base_usd: {{BASE_USD}}
base_basis: "{{BASE_BASIS}}"
tiny_usd: {{TINY_USD}}
lead_usd: {{LEAD_USD}}
terms: {{TERMS}}
aliases: {{ALIASES}}
match_traps: {{MATCH_TRAPS}}
thesis_drivers: {{THESIS_DRIVERS}}
open_items: {{OPEN_ITEMS}}
{{OPTIONAL_KEYS}}
# Optional keys, no others: filer_type, cik, exchange, fx_as_of, alt_base, unit_base, shares_outstanding, market_cap_usd, last_print, next_print_expected, key_customers, anchor_holders, removed, status_events
---

# {{TICKER}}: {{NAME}}

## Identity & matching

{{IDENTITY}}

## What the stock trades on

{{THESIS}}

## Materiality bases

{{MATERIALITY}}

## Event ladder for this name

The default bands in core.md apply, except where a line below differs.

{{EVENT_LADDER}}

## Always surface (floors)

{{FLOORS}}

## Noise patterns

{{NOISE}}

## Catalyst calendar

Context only, never graded.

{{CATALYSTS}}

## Customers, programs, agencies & counterparties

{{CUSTOMERS}}

## Competitors & read-through

{{COMPETITORS}}

## Source coverage gaps

{{SOURCE_GAPS}}

## Grader notes

{{GRADER_NOTES}}
