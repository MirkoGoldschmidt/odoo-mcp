---
name: odoo-api
description: >-
  Anleitung zum Lesen und Schreiben von Odoo-Daten (Odoo 17–19) über den
  Odoo-MCP bzw. die externe API: Angebote/Aufträge, Partner, Varianten,
  Einkauf, Wareneingang, Nummernkreise, Übersetzungen, Berichte. Nutze diesen
  Skill IMMER, wenn du über den Odoo-MCP schreibend arbeitest. Kernproblem:
  `create`/`write` über die API lösen KEINE onchange-Logik aus, daher werden
  partnerabhängige Felder (Preisliste, Währung, Steuerposition) sonst falsch
  gesetzt.
---

# Odoo über die API: Datensätze korrekt anlegen und ändern

## Umgebungen und Sicherheit

- `odoo_list_environments` zeigt die konfigurierten Umgebungen und ob sie
  `readonly` sind.
- **Produktion nur lesen**, solange der Nutzer nicht ausdrücklich etwas
  anderes sagt. Schreibziel ist standardmäßig eine Test-/Staging-Umgebung.
- Ist Produktion beschreibbar konfiguriert (`readonly: false`), greift der
  serverseitige Schutz nicht mehr. Über die API gibt es kein Undo. Vor jedem
  Schreiben in Produktion genau benennen, was geschrieben wird, und
  bestätigen lassen.
- `config.json` wird beim **Serverstart** gelesen. Änderungen (URL, Key,
  `readonly`) wirken erst nach einem Neustart des MCP-Servers.
- **Odoo.sh-Staging-Builds** bekommen bei jedem Neuaufbau eine neue Adresse,
  Datenbank und neue API-Keys (Build-ID im Hostnamen). Die alte Adresse löst
  danach nicht mehr auf → Config anpassen, Server neu starten.
- **Keine Datensatz-IDs hart verdrahten.** Ein Restore oder Neuaufbau vergibt
  neue IDs. Objekte über Namen auflösen (`complete_name` bei Lagerorten,
  `default_code` bei Produkten, XML-IDs über `ir.model.data`).

## ⭐ Die wichtigste Regel: onchange läuft über die API NICHT

In der Oberfläche füllt die Auswahl des Kunden automatisch Preisliste,
Währung, Steuerposition, Zahlungsbedingung usw. Diese Logik steckt in
onchange-/compute-Methoden. Über `create`/`write` werden **onchange nicht
ausgelöst**, berechnete Felder aber schon, solange man sie nicht überschreibt.

> **Partnerabhängige Felder NICHT explizit setzen. Weglassen, damit Odoo sie
> aus dem Partner berechnet.** Werden sie gesetzt, ist die Automatik
> überschrieben (typischer Fehler: Inlands-Preisliste und 19 % USt. für einen
> Auslandskunden).

## Angebot (`sale.order`) anlegen

Richtig — minimal:

```json
{
  "partner_id": 123,
  "order_line": [
    [0, 0, {"product_id": 456, "product_uom_qty": 1}],
    [0, 0, {"display_type": "line_note", "name": "Hinweistext"}]
  ]
}
```

Weglassen (wird berechnet): `pricelist_id`, `currency_id`,
`fiscal_position_id`, `payment_term_id`, in der Zeile `price_unit` und
`tax_ids`.

Prüfen:

```
odoo_read res.partner [id] fields=[property_product_pricelist, property_account_position_id, country_id]
odoo_read sale.order [id] fields=[pricelist_id, fiscal_position_id, currency_id, amount_untaxed, amount_tax, amount_total, state]
```

**Korrigieren statt basteln:** Ein Entwurf mit falsch überschriebenen Feldern
lässt sich am zuverlässigsten löschen und sauber neu anlegen. Das Erzwingen
der Neuberechnung überschriebener Felder ist fragil. Löschen verbraucht die
Nummer.

**Marge 100 %** heißt fast immer: kein Kostenpreis (`standard_price`) am
Produkt.

## Partner anlegen

- Erst suchen (`email`, `name ilike`, normalisierter Name ohne Rechtsform).
  Nicht jede Namensgleichheit ist eine Dublette (Landesgesellschaften).
- Ansprechpartner: `{"name", "parent_id": <firma>, "type": "contact", ...}`.
- **Odoo prüft die USt-IdNr. beim Schreiben** und lehnt ungültige ab.
  Leerzeichen vorher entfernen. Beim Massenimport je Datensatz schreiben und
  Ablehnungen sammeln, statt per Bulk-`write` beim ersten Fehler abzubrechen.
  Abgelehnte Nummern melden statt erzwingen — oft sind sie im Altsystem
  wirklich falsch.
- ⚠️ **USt-IdNr. gesetzt, Land leer** ist gefährlich: Die Steuerfindung
  (Inland gegen EU-Reverse-Charge) hängt am **Land**. Nach Importen zählen,
  wie viele Partner ohne Land sind.
- Korrigiert man die Steuerposition am Partner nachträglich, ziehen bestehende
  Belege nicht nach — dort `fiscal_position_id` am Beleg **und** `tax_ids` an
  den Zeilen setzen.
- Bestehende, gepflegte Partner beim Import nicht überschreiben, nur Lücken
  füllen und Abweichungen ausweisen.

## Varianten und konfigurierbare Produkte

- `product.product` ist die Variante, `product.template` die Vorlage. Optionen
  stecken in `product_template_attribute_value_ids`.
- Variante finden: `product.template.attribute.value` lesen und je Wert einen
  `in`-Term auf `product_template_attribute_value_ids` setzen.
- Nur Attribute mit `create_variant='always'` bilden Varianten. Werte von
  Attributen mit `no_variant` gehören in der Auftragszeile in
  `product_no_variant_attribute_value_ids`.
- Lagerartikel: `type='consu'` **plus** `is_storable=True` (Odoo 17+; ein
  `type='product'` gibt es nicht mehr).
- `type` lässt sich nur je Datensatz schreiben (`Expected singleton` bei
  mehreren Vorlagen) — in einer Schleife schreiben.

## Übersetzte Felder (Text vs. HTML)

Zwei Mechaniken, die sich gegensätzlich verhalten. Vorher prüfen:
`env['product.template']._fields['<feld>'].translate`.

- **`translate=True`** (z. B. `name`, `description_sale`): je Sprache einzeln
  mit `context={'lang': 'de_DE'}` schreiben. Ein `write` ohne Sprachkontext
  ändert nur die Sprache des API-Benutzers (oft `en_US`) — die deutsche
  Oberfläche zeigt dann weiter den alten Namen, und die Suche findet den
  neuen nicht.
- **`translate=html_translate`** (z. B. `description_ecommerce`): termweise.
  Beide Sprachen nacheinander zu schreiben **zerstört** das Ergebnis. Richtig:
  Quellsprache schreiben, dann `update_field_translations(feld, {'de_DE':
  {quell_term: ziel_term}})`. Terme sind die Textknoten, HTML-escaped.
- Danach beide Sprachen zurücklesen und auf Reste der jeweils anderen Sprache
  prüfen.

## Einkauf

- **Einstandskosten** (Rüst-, Fracht-, Zollkosten usw.) als Dienstleistung
  anlegen: `{"type": "service", "is_storable": false, "landed_cost_ok": true,
  "purchase_ok": true, "sale_ok": false}`. Als Lagerartikel erzeugen sie
  unbuchbare Wareneingänge über „Rüstkosten, 1 Stück".
- Fehlen Artikel einer importierten Bestellung in Odoo, fällt die Zeile still
  heraus und die Bestellung ist zu billig — vorher anlegen.
- **Zurückrollen:** `button_draft` löst die Wareneingänge nicht auf (die
  bleiben „bereit" und müssen per `action_cancel` weg). `unlink` verlangt
  vorher `button_cancel`. Bestellungen deshalb im Entwurf anlegen und erst nach
  Prüfung bestätigen.
- **Zeile in einer bestätigten Bestellung tauschen** (nichts geliefert oder
  berechnet): `button_cancel`, `button_draft`, neue Zeile mit `price_unit`,
  `date_planned`, `tax_ids`, `sequence` ausdrücklich, alte Zeile `unlink`,
  Preis und Termin noch einmal schreiben (sonst rechnet Odoo den Termin aus
  der Lieferzeit neu), `button_confirm`.
- Bestätigen legt eine **Lieferanteninfo mit Lieferzeit 0** an, wenn keine
  existiert. Danach `delay`, Lieferantenartikelnummer und -name pflegen.

### Wareneingang und Lieferantenrechnung (Odoo 19)

- Dienstleistungen in Bestellungen (`qty_received_method='manual'`): „Erhalten"
  von Hand setzen, sonst nicht abrechenbar.
- Einen Knopf „Rechnung erstellen" gibt es in Odoo 19 nicht. Die Rechnung
  entsteht über den Smart-Button **„Rechnungsabgleich"**
  (`purchase.bill.line.match`) oder in einer neuen Lieferantenrechnung über
  „Autovervollständigung".
- Einstandskosten auf der Rechnung: Spalte „Einstandskosten" über optionale
  Spalten einblenden, dann „Einstandskosten erstellen" → Transfer wählen →
  „Berechnen" → „Validieren". `landed_cost_ok` ist nur bei Dienstleistungen
  sichtbar.
- Ein Duplikat-Hinweis bei gleicher Rechnungsnummer ist eine Warnung, keine
  Sperre.

## Lagerbestand setzen

On-hand ist nicht direkt schreibbar. Inventur: `stock.quant` mit Kontext
`inventory_mode=true` anlegen (`{product_id, location_id, inventory_quantity}`),
dann `action_apply_inventory`. Ausführlich im Skill
[odoo-lagerimport](../odoo-lagerimport/SKILL.md).

## Nummernkreise (`ir.sequence`)

- Bei `implementation='standard'` steht der echte Zähler in einer
  Postgres-Sequenz. `number_next` zeigt dann 1, der wahre Stand ist
  **`number_next_actual`** — berechnet, nicht gespeichert: nicht filterbar
  (Domain wirft einen Fehler bzw. auf `number_next` still 0 Treffer), aber
  schreibbar. Also alle laden, in der Anwendung filtern, je Satz schreiben.
- Vor dem Zurücksetzen prüfen, ob schon Belege existieren — sonst doppelte
  Nummern.
- `account.move` nutzt seit Odoo 17 keine `ir.sequence`, sondern die höchste
  vorhandene Nummer im Journal und Zeitraum.
- **Mietaufträge teilen sich den Zähler mit Angeboten** (`sale.order`). Wer
  viele Mietaufträge importiert, verschiebt die Angebotsnummern.

## Berichte und Drucken

- Der Knopf **„Drucken" in der Kopfleiste** (Angebot, Lieferung) ruft fest
  einen Standardbericht auf und geht am Druckmenü vorbei. Wer eigene Berichte
  einführt, muss auch diesen Knopf umbiegen.
- **Rechnungen** wählen ihren Bericht über Kunde
  (`invoice_template_pdf_report_id`) → Journal → Standard. Eigene
  Rechnungsberichte brauchen `is_invoice_report = True`, sonst kein
  abgelegtes PDF und keine E-Rechnung.
- Versendete Rechnungen behalten ihr damals erzeugtes PDF.
- **PDF prüfen ohne Login:** `get_portal_url(report_type='pdf')` am Auftrag
  bzw. an der Rechnung. Abruf mit `curl` (Python-`urllib` scheitert auf macOS
  oft am Zertifikat).
- **IoT-Drucker** werden am Bericht hinterlegt (`ir.actions.report.device_ids`).
  An USB angeschlossene Etikettendrucker drucken bei jedem Neuerkennen ein
  Statusetikett „IoT Box Connected" — fest im Treiber. Über LAN angebunden
  passiert das nicht.

## Server-Aktionen und Massenoperationen

- Massenänderungen nicht über hunderte einzeln übertragene IDs, sondern
  serverseitig: temporäre `ir.actions.server` (`state='code'`), die per Domain
  selbst sucht und in Batches arbeitet; wiederholt `run()` bis `search_count`
  0 ist; danach löschen. Alternativ Skript mit `scripts/od.py` oder
  `scripts/mcp_batch.mjs`.
- ⚠️ `raise UserError` am Ende einer Server-Aktion **rollt die Transaktion
  zurück** — Ergebnisse nie so ausgeben.
- `safe_eval` verbietet Attributzuweisung: statt `rec.feld = x` immer
  `rec.write({'feld': x})`.
- Private Methoden (`_…`) sind per RPC nicht aufrufbar.
- **XML-RPC** scheitert an `None`-Rückgaben (`cannot marshal None`) und rollt
  dabei zurück → für Schreibläufe JSON-RPC (`/jsonrpc`) nehmen.

## Odoo.sh: Restore setzt auch den Code zurück

Nach einem Datenbank-Restore läuft die Instanz auf dem Commit des Backups.
`update_list()` hilft nicht. Produktions-Branches haben keinen Rebuild-Knopf;
ein leerer Commit (`git commit --allow-empty`) baut auf dem aktuellen Stand neu.

## Vor jeder größeren Schreiboperation

- Umfang mit `odoo_search_count` ermitteln, bei Bulk-Änderungen bestätigen
  lassen, erst einen Datensatz testen.
- Danach mit `odoo_read`/`search_count` verifizieren und faktentreu berichten,
  inklusive nicht verarbeiteter Sonderfälle.
