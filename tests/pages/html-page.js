// One synthetic HTML document for the reader and for the modal of a source: structure, many links, figures, and
// everything that must not be taken over. Every outside address is on evil.example.
const links = Array.from({length: 12}, (_, n) => `<a href="https://site${n}.example/page?q=${n}">link ${n}</a>`).join(
  ', '
)
export const page =
  '<h1 onclick="steal()">Release <em>plan</em></h1>\n' +
  '<script src="https://evil.example/run.js">window.ran = true</script>\n' +
  '<style>p { background: url(https://evil.example/pixel.png) }</style>\n' +
  `<p style="color:red">First <strong>bold</strong> and <code>code</code> words.<br>Second line. ${links}</p>\n` +
  '<ul><li>one</li><li>two<ol><li>deeper</li></ol></li></ul>\n' +
  '<table><thead><tr><th>Name</th><th>Count</th></tr></thead><tbody><tr><td>apples</td><td>3</td></tr>' +
  '<tr><td>pears</td><td>5</td></tr></tbody></table>\n' +
  '<figure><div class="flow"><div class="box">Build</div><div class="arrow">then</div><div class="box">Ship</div></div>' +
  '<figcaption>The flow</figcaption></figure>\n' +
  '<figure><img src="https://evil.example/chart.png" alt="Sales by month"><figcaption>Sales</figcaption></figure>\n' +
  '<figure><img src="https://evil.example/empty.png"></figure>\n' +
  '<figure><pre>a -&gt; b</pre><figcaption>Plain figure</figcaption></figure>\n' +
  '<form action="https://evil.example/post"><label>Your name</label><input name="who" value="secret">' +
  '<button>Send</button></form>\n' +
  '<iframe src="https://evil.example/frame"></iframe><link rel="stylesheet" href="https://evil.example/a.css">\n' +
  '<blockquote><p>Quoted words</p></blockquote>\n<p>The end.</p>\n'
