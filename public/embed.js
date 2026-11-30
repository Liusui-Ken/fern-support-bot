// Fern chat widget loader. Add to any website:
//   <script src="https://YOUR-HOST/embed.js" async></script>
// It adds a small iframe in the corner; the chat runs inside it, isolated from your page's styles.
(function () {
  if (window.__fernLoaded) return;
  window.__fernLoaded = true;
  var script = document.currentScript;
  var base = script.src.replace(/embed\.js(\?.*)?$/, '');
  var frame = document.createElement('iframe');
  frame.src = base + 'index.html#/widget';
  frame.title = 'Customer support chat';
  frame.setAttribute('allowtransparency', 'true');
  var closed = 'width:84px;height:84px;';
  frame.style.cssText = 'position:fixed;right:8px;bottom:8px;border:0;z-index:2147483000;background:transparent;color-scheme:normal;' + closed;
  document.body.appendChild(frame);
  window.addEventListener('message', function (e) {
    if (e.source !== frame.contentWindow || !e.data || e.data.type !== 'fern:size') return;
    var small = window.innerWidth < 480;
    frame.style.width = e.data.open ? (small ? '100vw' : '420px') : '84px';
    frame.style.height = e.data.open ? (small ? '100dvh' : 'min(680px, calc(100vh - 16px))') : '84px';
    frame.style.right = frame.style.bottom = e.data.open && small ? '0' : '8px';
  });
})();
