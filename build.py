# -*- coding: utf-8 -*-
import io, os
ROOT = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(ROOT, 'src')
rd = lambda n: io.open(os.path.join(SRC, n), encoding='utf-8').read().replace('\r\n', '\n')
html = rd('before.html') + '<style>\n' + rd('style.css') + '\n</style>' + rd('middle.html') + '<script type="module">\n' + rd('app.js') + '\n' + rd('tail.html')
out = os.path.join(ROOT, 'index.html')
io.open(out, 'w', encoding='utf-8', newline='\n').write(html)
print('[OK]', len(html.encode('utf-8')), 'bytes')
