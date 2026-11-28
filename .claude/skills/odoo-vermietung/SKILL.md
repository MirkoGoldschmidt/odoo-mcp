---
name: odoo-vermietung
description: >-
  Anleitung für Vermietung, Leih- und Demogeräte in Odoo 19 Enterprise
  (sale_renting, sale_stock_renting) über die API: eigenes Mietlager mit
  „Rental pickings“, Mietaufträge anlegen, Ausgabe und Rückgabe, Erinnerung
  bei Überfälligkeit, kostenfreie Teststellungen und das Verhältnis zu
  Anlagevermögen. Nutze diesen Skill IMMER, wenn es um Mietaufträge,
  Leihgeräte oder Teststellungen geht. Kernprobleme: Odoo legt die Abholregel
  nicht an, das Ziel einer Bewegung kommt aus dem Vorgangstyp, und Lagerwert
  und Anlagevermögen sind nicht verknüpft.
---

# Vermietung und Leihgeräte in Odoo 19

## 1. Aufbau mit „Rental pickings“ (empfohlen)

| Objekt | Einrichtung |
|---|---|
| Lager | eigenes Mietlager, z. B. `LG`, einstufig Eingang/Lieferung |
| Pool (Gerät im Haus) | `LG/Bestand` |
| Gerät beim Kunden | `LG/Kunde` (intern, im Lager LG) |
| `res.company.rental_loc_id` | `LG/Kunde` |
| „Rental pickings“ | an |
| Vorgangstyp Hinweg | eigener Typ „Verleih“ (`outgoing`), Standard `LG/Bestand → LG/Kunde` |
| Vorgangstyp Rückweg | eigener Typ „Rückgabe“ (`incoming`), Standard `LG/Kunde → LG/Bestand` |
| Route „Rental“ (`sale_stock_renting.route_rental`) | Regel Bestand → Kunde (Typ Verleih, **von Hand anlegen**), Regel Kunde → Bestand (Typ Rückgabe) |
| Mietauftrag | `warehouse_id` = Mietlager |

Warum so:

1. **Odoo legt keine Abholregel an.** Beim Einschalten von Rental pickings
   entsteht je Lager nur die Rückgaberegel. Ohne Hinweg scheitert das
   Bestätigen („keine Regel gefunden, um … aufzufüllen“).
2. **Odoo 19 nimmt das Ziel einer Bewegung aus dem Vorgangstyp**, nicht aus
   der Regel (die landet nur in `location_final_id`). Mit dem normalen Typ
   „Lieferaufträge“ geht das Gerät an `Partners/Customers`, und die Rückgabe
   findet es nicht. Deshalb eigene Vorgangstypen mit passenden Standardorten.
3. Mit diesem Aufbau hat der Rückgabebeleg den Verleih in `move_orig_ids`:
   er wartet, bis der Verleih bestätigt ist, und ist dann bereit.

Beide Orte sind intern → der Lagerwert bleibt während der Ausleihe im
Bestand, keine Abgangsbuchung. Richtig, solange das Eigentum nicht übergeht.

## 2. Mietauftrag über die API

```jsonc
{
  "partner_id": 123,
  "is_rental_order": true,
  "warehouse_id": <mietlager>,
  "rental_start_date": "2026-09-15 08:00:00",
  "rental_return_date": "2026-10-13 16:00:00",
  "order_line": [[0, 0, {"product_id": 456, "product_uom_qty": 1, "is_rental": true}]]
}
```

- Der Zeitraum steht am **Auftrag**. `start_date`/`return_date` an der Zeile
  sind nicht gespeichert.
- `action_confirm()` erzeugt Verleih und Rückgabe. Der Verleih reserviert
  *irgendeine* freie Seriennummer — die gewünschte über die API eintragen.
- `rental_status`: `draft → pickup → return → returned`.
- Ohne Rental pickings: Der Assistent `rental.order.wizard` füllt seine Zeilen
  nicht selbst; Zeilen (`order_line_id`, `product_id`, `status`,
  `qty_delivered`, `pickedup_lot_ids`) beim `create` mitgeben, sonst tut
  `apply` nichts.
- Mietaufträge nutzen den Nummernkreis der Angebote.

## 3. Kostenfreie Teststellungen

- Produkt: `tracking='serial'`, `rent_ok=True`, `list_price=0`. Ohne
  `product.pricing`-Regel sind Mietzeilen dann preisfrei. `sale_ok=False`
  blockiert die Vermietung nicht.
- Mietaufträge zum Preis 0 stehen trotzdem auf `invoice_status = to invoice`.
  Sperren hilft nicht; eine 0-€-Rechnung setzt sie auf „fakturiert“ (schon als
  Entwurf). Besser keine 0-€-Rechnungen, sondern Mietaufträge in „Zu
  fakturieren“ herausfiltern (`is_rental_order = False`).
- **Kostenpflichtige Verlängerung:** im selben Auftrag `rental_return_date`
  verschieben und eine Dienstleistungszeile (`invoice_policy='order'`)
  hinzufügen. Odoos Mietpreisregeln gelten ab dem ersten Tag und taugen dafür
  nicht.

## 4. Erinnerung bei Überfälligkeit

`base.automation` auf `sale.order`, Auslöser `on_time` über
`rental_return_date`, z. B. 1 Tag danach, Filter `is_rental_order`,
`rental_status = 'return'`, `user_id != False`; Aktion `next_activity` an den
Verkäufer.

- `is_late` ist nicht gespeichert und taugt nicht als Filter.
- Ohne Filter auf `user_id` weist Odoo die Aufgabe jemand anderem zu.
- Zeitauslöser arbeiten ab `last_run`: Altfälle, deren Termin vor dem letzten
  Lauf lag, bekommen keine Aufgabe mehr — einmalig per Skript nachziehen.
  Testen über `ir.cron.method_direct_trigger` des Crons „Automation Rules“.

## 5. Leihgeräte als Anlagevermögen

Geräte, die dauerhaft dem Betrieb dienen, sind in der Regel Anlagevermögen,
nicht Vorräte (mit der Steuerberatung klären).

- Anlagen-Modell (`account.asset`, `state='model'`) mit Nutzungsdauer;
  `account.account.create_asset` am Anlagekonto erzeugt aus jeder Buchung dort
  automatisch eine Anlage — dann besser ein eigenes Unterkonto.
- Übernahme bestehender Anlagen: Anschaffungswert und -datum, AfA bis zum
  Stichtag als `already_depreciated_amount_import`, dann `validate`. Ohne
  Eröffnungsbuchung über den Buchwert läuft das Anlagekonto ins Minus.
- ⚠️ **Lagerwert und Anlagevermögen sind NICHT verknüpft.** `account.asset`
  hat kein Feld zu Produkt, Seriennummer oder Lagerort. Steht am Leihprodukt
  ein Kostenpreis, erscheint der Wert doppelt (Lagerwert **und**
  Anlagenspiegel). Leihprodukte deshalb mit Kost 0 führen, und das
  Bestandskonto ihrer Kategorie **nicht** auf das Anlagekonto stellen — der
  Bestandsabschluss würde sonst den Anlagenbestand gegen das Variationskonto
  ausbuchen.
- Verkauf eines Leihgeräts ist ein **Anlagenabgang**, kein Warenverkauf.
