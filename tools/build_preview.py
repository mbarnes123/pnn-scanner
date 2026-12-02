#!/usr/bin/env python3
"""Builds one self-contained demo page (made-up bags, no Firebase) for previewing on claude.ai."""
import re, sys, pathlib
D = pathlib.Path(__file__).resolve().parent.parent
out = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else D / 'preview.html')
html = (D / 'index.html').read_text()
body = html.split('<!--BODY-->')[1].split('<!--/BODY-->')[0]
page = f'''<title>PNN Bag Scanner</title>
<meta name="claude:viewport-fit-sides" content="cover">
<style>
{(D / 'style.css').read_text()}
</style>
{body}
<script>window.PNN_CONFIG={{eventName:'Project Night Night 2026',firebase:null}};window.PNN_PREVIEW=true;</script>
<script src="https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js"></script>
<script>
{(D / 'store-demo.js').read_text()}
</script>
<script>
{(D / 'app.js').read_text()}
</script>
'''
out.write_text(page)
print('wrote', out, len(page), 'bytes')
