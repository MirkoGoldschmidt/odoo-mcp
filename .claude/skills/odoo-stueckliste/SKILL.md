---
name: odoo-stueckliste
description: >-
  Anleitung zum Anlegen und Prüfen von Stücklisten (mrp.bom) für
  konfigurierbare Produkte in Odoo 17–19: eine Stückliste je Produktvorlage
  mit variantenabhängigen Zeilen. Nutze diesen Skill IMMER, wenn eine
  Stückliste angelegt, geändert oder geprüft wird. Kernproblem: Werte
  verschiedener Attribute an einer Zeile werden UND-verknüpft, sodass Teile
  in manchen Varianten still fehlen.
---

# Stücklisten für konfigurierbare Produkte

## 1. Aufbau

- **Eine Stückliste je Produktvorlage**, nicht je Variante.
- Zeilen, die nur für bestimmte Varianten gelten, tragen
  `bom_product_template_attribute_value_ids` (Feld „Gilt für Varianten“).
- Nur Attribute mit `create_variant='always'` können hier verwendet werden.
- Gemeinsame Teile ohne Variantenbezug.

## 2. ⚠️ Mehrere Attribute an einer Zeile = UND

Odoo nimmt eine Zeile, wenn die Variante **je Attribut** einen der
angegebenen Werte hat. Werte **desselben** Attributs sind ODER, Werte
**verschiedener** Attribute UND.

Beispiel: Eine Zeile mit „Steckplatz 1: Modul A“ **und** „Steckplatz 2:
Modul B“ gilt nur, wenn beide Steckplätze so bestückt sind. Ein Gerät mit nur
Modul A bekommt die Teile dieser Zeile **nicht** — ohne Fehlermeldung.

Richtig: je Attribut eine eigene Zeile.

**Prüfabfrage** nach jeder Änderung: Zeilen, deren Werte zu mehr als einem
Attribut gehören, sind fast immer ein Fehler.

```python
from od import Odoo   # scripts/od.py
O = Odoo('staging')
L = O.x('mrp.bom.line', 'search_read',
        [['bom_product_template_attribute_value_ids', '!=', False]],
        fields=['bom_id', 'product_id', 'bom_product_template_attribute_value_ids'])
ids = sorted({i for l in L for i in l['bom_product_template_attribute_value_ids']})
attr = {p['id']: p['attribute_id'][0] for p in
        O.x('product.template.attribute.value', 'read', ids, fields=['attribute_id'])}
for l in L:
    if len({attr[i] for i in l['bom_product_template_attribute_value_ids']}) > 1:
        print(l['id'], l['bom_id'][1], l['product_id'][1])
```

## 3. Prüfen

- Je Variante stichprobenartig einen Fertigungsauftrag im Entwurf anlegen und
  die Komponenten gegen die Quelle (z. B. Stückliste der Fertigung) halten.
  Danach den Entwurf wieder stornieren.
- Fehlt an Komponenten der `standard_price`, ist die errechnete Produktkost zu
  niedrig.
