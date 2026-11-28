---
name: odoo-lagerimport
description: >-
  Anleitung zum Übernehmen von Lagerbeständen und Einstandspreisen aus einem
  Altsystem (ERP, Excel-Export) nach Odoo 17–19 über die API: Inventur per
  stock.quant, Kostenpreise, Lagerorte und Lagerplätze, Fremdeigentum
  (Konsignation), Kategorien und Bestandsbewertung. Nutze diesen Skill IMMER,
  wenn Bestände oder Kostenpreise nach Odoo geschrieben werden. Kernprobleme:
  on-hand ist nur per Inventur setzbar, Summenzeilen werden leicht doppelt
  gebucht, und die Reihenfolge Kost/Bestand entscheidet über unnötige
  Neubewertungen.
---

# Lagerbestände nach Odoo übernehmen

Importziel ist immer eine Test-/Staging-Umgebung, solange der Nutzer nicht
ausdrücklich Produktion verlangt. Ein Massenimport von Beständen verändert
echte Lagerwerte und ist über die API nicht rückholbar.

## 1. Quelle verstehen, bevor geschrieben wird

- **Summenzeilen erkennen.** Viele Altsysteme führen je Artikel eine Zeile je
  Lagerort **und** eine Summenzeile über alle Lagerorte. Die Summenzeile nie
  importieren, sonst ist der Bestand doppelt. Prüfen: Summe == Σ Lagerzeilen.
- **Lagerwert nicht importieren.** Odoo rechnet den Wert aus Menge × Kost.
  Den Einstandspreis je Lagerort als Wert / Menge ableiten, bei mehreren
  Lagerorten mengengewichtet.
- **Unbewertete Lager** (Abschreibungslager, Konsignation) führen oft Wert 0.
  Kost je Artikel nur aus den bewerteten Lagern rechnen. Artikel, die in einem
  unbewerteten **und** einem bewerteten Lager liegen, melden: `standard_price`
  gilt in Odoo produktweit.
- **Daten sind live.** Zwischen zwei Läufen ändern sich die Zahlen. Wichtig
  ist nur, dass Quelle und Odoo im selben Lauf übereinstimmen.

## 2. Zielumgebung prüfen

Produktion ist **kein Klon** von Staging. Vor dem Import per `complete_name`
abgleichen und Fehlendes anlegen:

- Lagerorte (Lagerorte, die nicht automatisch für Lieferungen reserviert
  werden sollen — Sperrlager, Konsignation — **nicht** unter `WH/Stock` hängen),
- Produktkategorien,
- Lagerplätze (Bins).

Wer Lagerorte nicht anlegt, verliert die zugehörigen Zeilen stillschweigend.

**Neue Kategorien mit derselben Bewertungsmethode** wie die bisherige anlegen
(`property_cost_method`, `property_valuation`). Mit dem Odoo-Default angelegt,
löst das Umkategorisieren eine ungewollte Neubewertung aus.

## 3. Ablauf

1. **Analysieren ohne Schreiben:** Zeilen mit Menge ≠ 0, Lagerorte und
   Präfixe auszählen, Summenzeilen-Hypothese prüfen.
2. **Gegen Odoo abgleichen:** `default_code` normalisiert (`strip().upper()`).
   ⚠️ `search_read` liefert ohne `limit` je nach Client nur 80 Sätze.
3. **Sonderfälle mit dem Nutzer klären:** fehlende Produkte, negative
   Bestände (per Inventur nicht buchbar — überspringen und melden), Präfix-
   oder Mapping-Widersprüche.
4. **Vorhandenen Bestand prüfen** (`stock.quant`, `location_id.usage =
   internal`). Platzhalterbestände auf 0 setzen, sonst Doppelbestand.
5. **Fehlende Produkte anlegen:** `{name, default_code, type: 'consu',
   is_storable: true, standard_price}`.
6. **Kostenpreise setzen — vor dem Bestand** (Abschnitt 4).
7. **Bestand per Inventur buchen** (Abschnitt 5).
8. **Verifizieren** (Abschnitt 8).

Immer erst einen Datensatz end-to-end testen, dann im Batch
(Quants zu je ~100 anlegen, `action_apply_inventory` zu je ~200).

## 4. Kostenpreis (`standard_price`)

- **Reihenfolge: erst Kost, dann Bestand.** Bei Menge 0 löst ein
  `standard_price`-Write keine Bewertungsbuchung aus; der danach gebuchte
  Bestand ist direkt richtig bewertet. Umgekehrt entsteht zusätzlich eine
  Neubewertung.
- **AVCO rundet zurück.** Die Bewertung wird auf Währungsstellen gerundet und
  der Kostenpreis daraus zurückgerechnet. Bei Menge 1 wandert die dritte
  Nachkommastelle — kein Schreibfehler.
- Nach Kostenwert gruppieren spart Writes.

## 5. Bestand per Inventur

```jsonc
// Quant anlegen
{ "model": "stock.quant", "method": "create",
  "args": [[{"product_id": 123, "location_id": 8, "inventory_quantity": 75}]],
  "kwargs": {"context": {"inventory_mode": true}} }

// Inventur anwenden
{ "model": "stock.quant", "method": "action_apply_inventory",
  "args": [[<quant_ids>]], "kwargs": {"context": {"inventory_mode": true}} }
```

- Mehrere Quellzeilen auf **denselben** Lagerort → summieren, sonst
  überschreibt der zweite Import den ersten.
- Seriennummern-/Los-Pflicht (`tracking`): Nummern nicht erfinden, nachfragen.
- `action_apply_inventory` gibt `None` zurück → über JSON-RPC aufrufen, nicht
  XML-RPC (siehe Skill [odoo-api](../odoo-api/SKILL.md)).

## 6. Fremdeigentum (Konsignation)

Mit „Verschiedene Lagereigentümer verwalten" bekommt der Quant ein
`owner_id`. Beim Inventur-Quant mitgeben. Owner-Bestände sind aus der
Bewertung ausgeschlossen. Eigene Bestände: kein Owner.

## 7. Lagerplätze und Kategorien

- **Lagerplätze** als interne Unterlagerorte von `WH/Stock`. Vorhandene über
  den Leaf-Namen matchen, fehlende anlegen. Nur eindeutige Angaben zuordnen;
  Mehrfachangaben und Freitext auf `WH/Stock` lassen.
- Bei leerer Zieldatenbank direkt in den Lagerplatz buchen statt erst auf
  `WH/Stock` und dann umzulagern.
- **Kategorien nach Präfix:** Präzedenz in Code partitionieren
  (spezifischster Präfix gewinnt), nicht mehrere überlappende Domains
  schreiben.

## 8. Verifikation

- Menge je (Produkt, Lagerort) gegen die Quelle: Soll == Ist.
- Kost == erwartete Kost (Toleranz dritte Nachkommastelle).
- Wert über `stock.quant.value` summieren (`value_svl` gibt es in neueren
  Versionen nicht mehr).
- Owner-Quants: `owner_id` gesetzt, Wert 0.
- Übersprungene Fälle (negativ, fehlende Produkte, unbekannte Lagerorte)
  ausdrücklich berichten.

## 9. Bestandsbewertung in Odoo 19

- Keine Stock-Input/Output-Zwischenkonten mehr. Es gibt ein
  **Bewertungskonto** (Firma oder Kategorie) und je Kategorie ein
  **Variationskonto** (GuV).
- Bewertung `periodic` („at closing") oder `real_time` („at invoicing") —
  gebucht wird bei der **Rechnung**, nicht beim Lieferschein.
- **Belegfreie Bewegungen (Inventur, Import) buchen nichts.** Bewertungskonto
  und Lagerwert laufen dadurch auseinander.
- **Anfangsbestand** kommt nur per Eröffnungsbuchung in die Bilanz:
  Bewertungskonto an Saldenvortrag — nie gegen das Variationskonto, sonst
  steht der ganze Bestand als Ertrag in der GuV. Und nur **eine** Quelle
  (Odoo-Eröffnungsbuchung **oder** Saldenvortrag aus der alten
  Buchhaltung), nie beide.
- **Bestandsabschluss** (`res.company.action_close_stock_valuation`,
  automatisch über `inventory_period` + Cron) bucht die Differenz zwischen
  Lagerwert und Kontosaldo gegen das Variationskonto. Vor dem Bestandsimport
  `inventory_period` auf `manual` stellen, sonst bucht der nächste Abschluss
  den importierten Bestand als Ertrag. Erst nach der Eröffnungsbuchung wieder
  aktivieren.

## 10. Checkliste

- [ ] Summenzeilen ausgeschlossen
- [ ] `search_read`-Limit hochgesetzt
- [ ] Lagerorte per `complete_name` aufgelöst, fehlende angelegt
- [ ] Platzhalterbestände geräumt
- [ ] Kategorien mit gleicher Bewertungsmethode
- [ ] Kost vor Bestand
- [ ] Einzeltest vor Batch
- [ ] JSON-RPC für `action_apply_inventory`
- [ ] `inventory_period` vor dem Import auf `manual`
- [ ] Verifiziert und Sonderfälle berichtet
