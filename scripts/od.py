"""Kleiner Odoo-Helfer für Skripte, nutzt dieselbe config.json wie der MCP-Server.

    from od import Odoo
    o = Odoo('staging')
    o.x('res.partner', 'search_read', [['is_company', '=', True]], fields=['name'], limit=5)

Die Config wird über ODOO_MCP_CONFIG gefunden, sonst ../config.json neben
diesem Skript.

Nutzt JSON-RPC statt XML-RPC: XML-RPC kann `None`-Rückgaben nicht
serialisieren (Odoo antwortet mit allow_none=False), was bei Methoden wie
stock.quant.action_apply_inventory zum Abbruch führt — und die Transaktion
wird dabei zurückgerollt.
"""
import itertools
import json
import os
import ssl
import urllib.request

_HIER = os.path.dirname(os.path.abspath(__file__))
_PFAD = os.environ.get('ODOO_MCP_CONFIG') or os.path.join(_HIER, '..', 'config.json')
with open(_PFAD) as f:
    _C = json.load(f)
_ID = itertools.count(1)


def _ssl_kontext():
    try:
        import certifi
        return ssl.create_default_context(cafile=certifi.where())
    except ImportError:
        if os.path.exists('/etc/ssl/cert.pem'):  # macOS ohne certifi
            return ssl.create_default_context(cafile='/etc/ssl/cert.pem')
        return ssl.create_default_context()


class OdooError(RuntimeError):
    pass


class Odoo:
    def __init__(self, env='staging'):
        e = _C['environments'][env]
        self.env = env
        self.readonly = bool(e.get('readonly'))
        self.db, self.pw = e['db'], e['apiKey']
        # Odoo.sh-Adressen stehen teils mit /odoo im Pfad in der Config
        self.url = e['url'].rstrip('/').removesuffix('/odoo')
        self.ctx = _ssl_kontext()
        self.uid = self._call('common', 'authenticate', [self.db, e['username'], self.pw, {}])
        if not self.uid:
            raise SystemExit('Login fehlgeschlagen')

    def _call(self, service, method, args):
        payload = json.dumps({
            'jsonrpc': '2.0', 'method': 'call', 'id': next(_ID),
            'params': {'service': service, 'method': method, 'args': args},
        }).encode()
        req = urllib.request.Request(self.url + '/jsonrpc', payload, {'Content-Type': 'application/json'})
        with urllib.request.urlopen(req, context=self.ctx, timeout=300) as r:
            antwort = json.loads(r.read())
        if 'error' in antwort:
            fehler = antwort['error']
            daten = fehler.get('data', {})
            raise OdooError(daten.get('message') or fehler.get('message'))
        # Methoden ohne Rückgabe (action_apply_inventory) liefern kein 'result'
        return antwort.get('result')

    def x(self, model, method, *args, **kw):
        """execute_kw. Achtung: Das readonly-Flag der Config wird hier NICHT
        durchgesetzt — das tut nur der MCP-Server. Für Schreibläufe bewusst
        eine Umgebung ohne readonly wählen."""
        return self._call('object', 'execute_kw', [self.db, self.uid, self.pw, model, method, list(args), kw])


if __name__ == '__main__':
    import sys
    o = Odoo(sys.argv[1] if len(sys.argv) > 1 else 'staging')
    print('uid', o.uid, o.db, '(readonly)' if o.readonly else '')
