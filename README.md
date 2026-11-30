# Odoo MCP Server

Ein kleiner, abhängigkeitsfreier [MCP](https://modelcontextprotocol.io)-Server,
der Claude Code (oder einem anderen MCP-Client) Zugriff auf Odoo über die
externe JSON-RPC-API gibt. Dazu Skills mit Praxiswissen für das Schreiben über
die API (Odoo 17–19).

- **Keine externen Pakete.** Nur die Node-Standardbibliothek. Der gesamte Code
  steht in `server.mjs` und ist bewusst kompakt, damit man ihn vor dem Einsatz
  lesen kann.
- **Nichts auf dem Odoo-Server installieren.** Verbindung ausschließlich über
  die externe API mit einem API-Key.
- **Mehrere Umgebungen** (z. B. Produktion und Staging) mit eigenem
  Schreibschutz je Umgebung.

## Sicherheitsmodell

1. **Im Code:** Umgebungen mit `"readonly": true` verweigern jede
   Schreiboperation (`odoo_create`, `odoo_write`) und in `odoo_execute` alle
   Methoden außerhalb einer Lese-Whitelist — unabhängig von den Rechten des
   Odoo-Benutzers.
2. **In Odoo:** Für Produktion einen API-Benutzer mit reinen Leserechten
   verwenden (zweite Schranke).
3. **Zugangsdaten** liegen nur in `config.json`, die per `.gitignore`
   ausgeschlossen ist.

## Einrichtung

Voraussetzung: Node.js 18 oder neuer.

1. `config.example.json` nach `config.json` kopieren und je Umgebung URL,
   Datenbank, Benutzer und API-Key eintragen.
   API-Key in Odoo: *Einstellungen → Benutzer → [Benutzer] → Konto-Sicherheit →
   Neuer API-Schlüssel*. Bei Odoo.sh stehen URL und Datenbank im Dashboard je
   Branch.
2. Test:
   ```bash
   node server.mjs   # meldet auf stderr "gestartet. Umgebungen: ..."
   ```
3. In Claude Code einbinden, entweder per `.mcp.json` im Projekt (Vorlage
   `.mcp.example.json`, Pfad anpassen) oder:
   ```bash
   claude mcp add odoo -- node /ABSOLUTER/PFAD/server.mjs
   ```

Eine andere Config-Datei lässt sich über die Umgebungsvariable
`ODOO_MCP_CONFIG` angeben.

## Tools

| Tool | Zweck |
|---|---|
| `odoo_list_environments` | konfigurierte Umgebungen und Schreibschutz |
| `odoo_search_read` | suchen und lesen (Domain, Felder, Limit, Sortierung) |
| `odoo_read` | Datensätze per ID lesen |
| `odoo_search_count` | zählen |
| `odoo_fields_get` | Feld-Metadaten eines Modells |
| `odoo_create` | anlegen (nur ohne `readonly`) |
| `odoo_write` | ändern (nur ohne `readonly`) |
| `odoo_execute` | beliebiges `execute_kw`; bei `readonly` nur Lese-Methoden |

## Skills

Unter `.claude/skills/` liegen Anleitungen, die Claude Code automatisch lädt,
wenn das Projekt geöffnet ist:

| Skill | Inhalt |
|---|---|
| `odoo-api` | Schreiben über die API: onchange-Falle, Angebote, Partner, Varianten, Einkauf, Nummernkreise, Übersetzungen, Berichte |
| `odoo-lagerimport` | Bestände und Kostenpreise aus einem Altsystem übernehmen, Bestandsbewertung in Odoo 19 |
| `odoo-vermietung` | Vermietung/Leihgeräte mit Rental pickings, Mietaufträge, Anlagevermögen |
| `odoo-stueckliste` | Stücklisten für konfigurierbare Produkte, UND-Falle bei Varianten |

## Hilfsskripte

- `scripts/od.py` — Python-Helfer für eigene Skripte, nutzt dieselbe
  `config.json`. Setzt das `readonly`-Flag **nicht** durch.
- `scripts/mcp_batch.mjs` — startet den MCP-Server und schickt viele
  Tool-Aufrufe aus einer JSON-Datei nacheinander (für Massenänderungen).

## Lizenz

MIT, siehe [LICENSE](LICENSE).
