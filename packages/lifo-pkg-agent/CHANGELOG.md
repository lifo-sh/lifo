# lifo-pkg-agent

## 0.2.0

- Firefox reaches the box's own servers: `localhost`, `0.0.0.0` and `/etc/hosts` names go to the box, the relay carries the rest (lifo-sh/lifo#150).
- Firefox boots while the page is busy (#154), renders at the screen's resolution with pointer input on target at HiDPI (#158), and Back no longer crashes it on pages with a `beforeunload` handler.
- `browser open` returns as soon as Firefox shows an error page.

## 0.1.0

- First release: `agent` (WebLLM ReAct loop, from the browser-in-browser experiment) and `browser` (a text web browser), plus `lifo-pkg-agent/proxy`, the server endpoint `browser` reads pages through.
