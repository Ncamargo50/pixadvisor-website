"""Genera las paginas en portugues (/pt/) a partir de las bilingues en español.

Uso, desde la raiz del repo:  python tools/build_pt.py
NO editar pt/ a mano: se corrige index.html o servicios/*.html y se vuelve a generar.
Requiere beautifulsoup4.
"""
import glob, json, os, re
from bs4 import BeautifulSoup

BASE = 'https://pixadvisor.network'
META = json.load(open('tools/meta_pt.json', encoding='utf-8'))
WA_BO, WA_BR = 'wa.me/59172149171', 'wa.me/5543999819554'
MSG = [('Hola%20Pixadvisor%2C%20me%20interesa%20una%20demo%20de%20sus%20servicios.', 'Ol%C3%A1%20Pixadvisor%2C%20tenho%20interesse%20em%20uma%20demo%20dos%20servi%C3%A7os.'),
       ('Hola%20Pixadvisor%2C%20me%20interesa%20el%20paquete%20', 'Ol%C3%A1%20Pixadvisor%2C%20tenho%20interesse%20no%20pacote%20'),
       ('Hola%20Pixadvisor%2C%20quiero%20una%20cotizaci%C3%B3n%20personalizada%20basada%20en%20mi%20c%C3%A1lculo%20de%20ROI.', 'Ol%C3%A1%20Pixadvisor%2C%20quero%20uma%20cota%C3%A7%C3%A3o%20com%20base%20no%20meu%20c%C3%A1lculo%20de%20ROI.'),
       ('Hola%20Pixadvisor%2C%20quiero%20agendar%20una%20demo.', 'Ol%C3%A1%20Pixadvisor%2C%20quero%20agendar%20uma%20demo.')]


def url_pt(u, carpeta):
    """Ruta absoluta; las paginas con version PT apuntan a /pt/."""
    if re.match(r'(https?:|mailto:|tel:|data:|#)', u) or not u:
        return u
    camino, sep, ancla = u.partition('#')
    if not camino.startswith('/'):
        camino = '/' + os.path.normpath(os.path.join(carpeta, camino)).replace(os.sep, '/')
    if camino in ('/', '/index.html'):
        camino = '/pt/'
    elif camino.startswith('/servicios/') and camino.endswith('.html'):
        camino = '/pt' + camino
    return camino + sep + ancla


def generar(origen):
    s = BeautifulSoup(open(origen, encoding='utf-8').read(), 'html.parser')
    carpeta, home = os.path.dirname(origen), origen == 'index.html'
    m = META[origen]
    propia = BASE + '/pt/' + ('' if home else origen)
    for e in s.select('[data-lang-es]'):
        if e.parent is not None:
            e.decompose()
    s.html['lang'] = 'pt-BR'
    s.title.string = m['title']
    for sel in ('meta[name="description"]', 'meta[property="og:description"]', 'meta[name="twitter:description"]'):
        for e in s.select(sel):
            e['content'] = m['description']
    for sel in ('meta[property="og:title"]', 'meta[name="twitter:title"]'):
        for e in s.select(sel):
            e['content'] = m['title']
    s.select_one('link[rel="canonical"]')['href'] = propia
    s.select_one('meta[property="og:url"]')['content'] = propia
    s.select_one('meta[property="og:locale"]')['content'] = 'pt_BR'
    for e in s.select('meta[property="og:locale:alternate"]'):
        e['content'] = 'es_BO'
    for e in s.select('meta[name="keywords"]'):
        e.decompose()
    for sc in s.select('script[type="application/ld+json"]'):
        d = json.loads(sc.string)
        for g in d.get('@graph', [d]):
            if g['@type'] == 'FAQPage':
                g['@id'] = propia + '#faq'
                g['mainEntity'] = [{'@type': 'Question', 'name': f.summary.get_text(' ', strip=True),
                                    'acceptedAnswer': {'@type': 'Answer', 'text': f.p.get_text(' ', strip=True)}}
                                   for f in s.select('details.faq-item')]
            elif g['@type'] == 'BreadcrumbList':
                for i in g['itemListElement']:
                    i['name'] = {'Servicios': 'Serviços', 'Inicio': 'Início', 'Tecnología': 'Tecnologia', 'Contacto': 'Contato'}.get(i['name'], i['name'])
                    if i.get('item'):
                        i['item'] = i['item'].replace(BASE + '/', BASE + '/pt/', 1)
            elif g['@type'] == 'Service' and not home:
                g['description'], g['url'] = m['description'], propia
        if home:                                   # los servicios sueltos estan en español
            d['@graph'] = [g for g in d['@graph'] if g['@type'] != 'Service']
        sc.string = json.dumps(d, ensure_ascii=False)
    for e in s.find_all(True):
        for a in ('href', 'src'):
            if e.has_attr(a) and e.name != 'link' or (e.name == 'link' and a == 'href' and not e['href'].startswith('http')):
                e[a] = url_pt(e.get(a, ''), carpeta)
        if e.has_attr('style'):
            e['style'] = re.sub(r"url\('(?!/|data:|https?:)([^']+)'\)", r"url('/\1')", e['style'])
    for b in s.select('.lang-btn, #btn-es, #btn-pt'):
        on = b.get('data-lang') == 'pt' or b.get('id') == 'btn-pt'
        cl = [c for c in b.get('class', []) if c != 'active'] + (['active'] if on else [])
        b['class'] = cl
        if b.has_attr('aria-pressed'):
            b['aria-pressed'] = 'true' if on else 'false'
    for e in s.select('a.whatsapp-float'):
        e['href'] = e['href'].replace(WA_BO, WA_BR)
    t = str(s)
    # la URL manda: en /pt/ no se aplica el idioma guardado
    t, n = re.subn(r"if ?\((savedLang|saved|s)\) ?setLanguage\(\1\)", "setLanguage('pt')", t)
    assert n == 1, (origen, n)
    for a, b in MSG:
        t = t.replace(a, b)
    # el lector de Brasil escribe al WhatsApp de Brasil; la tarjeta de contacto conserva los dos
    t = re.sub(re.escape(WA_BO) + r'(?=\?)', WA_BR, t)
    destino = 'pt/' + origen
    os.makedirs(os.path.dirname(destino), exist_ok=True)
    open(destino, 'w', encoding='utf-8').write(t)
    return propia


if __name__ == '__main__':
    urls = [generar(o) for o in ['index.html'] + sorted(glob.glob('servicios/*.html'))]
    print(len(urls), 'paginas en pt/')
