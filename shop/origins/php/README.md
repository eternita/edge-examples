# Edge Supply - the PHP origin

The store of [SPEC.md](../../SPEC.md) in plain PHP 8.4: Apache with mod_php (prefork), one front controller,
[mustache/mustache](https://github.com/bobthecow/mustache.php) for the shared templates, and no framework. It is the
most common way PHP is still deployed, and it succeeds the older [frontcache-php](../../../frontcache-php/) example
(use case #2: Frontcache as a standalone proxy in front of an app in any language).

| file | |
|---|---|
| `index.php` | the whole application: routing, sessions and cart, the `x-frontcache-component-*` headers, `/origin/*` |
| `apache.conf` | every path to `index.php`, port `${PORT}`, prefork sized for slow requests |
| `php.ini` | APCu, and no PHP details in responses |
| `composer.json`, `composer.lock` | mustache/mustache |

The combine handler (SPEC §7) is `combinedProductCards()` in `index.php`: one query for all the cards.

## Shared state needs APCu

PHP is shared-nothing: every request starts with empty memory, and under prefork each runs in a process of its own.
The other origins keep sessions, carts, prices, counters and the chaos switch in a variable of the server process;
PHP has no such process. Here they live in [APCu](https://www.php.net/apcu), shared memory that Apache's parent
creates and every child inherits. Counters are `apcu_inc`, which is atomic; a cart is read, changed and written back
under a short lock. A real shop would use Redis or its database instead; APCu keeps the demo to one container.

Two more things follow from the process model:

- **Concurrency is processes.** A request that sleeps (an 800 ms search, a chaos `slow`) holds one Apache child and
  nobody else's. `apache.conf` starts 50 and allows 256.
- **Chaos `down` kills the child.** The process sends itself `SIGKILL` before writing a byte, so the client sees the
  connection close with no response (curl: *Empty reply from server*), and Apache starts a replacement.

## Run it

From `shop/`:

```bash
SHOP_LANG=php docker compose up -d --wait
```

The image is `php:8.4-apache` plus APCu (built with `pecl`) and the Composer `vendor/` directory from a
`composer:2` build stage.

Natively, with PHP 8.4, the APCu extension and Composer installed, PHP's built-in server stands in for Apache:

```bash
cd shop/origins/php
composer install
PHP_CLI_SERVER_WORKERS=8 SHOP_ROOT=../.. EDGE_URLS=http://localhost:9080 \
  php -d apc.enable_cli=1 -S 0.0.0.0:8000 index.php
```

`PHP_CLI_SERVER_WORKERS` is the number of requests it serves at once (Linux and macOS); the workers share APCu. A
chaos `down` kills a worker, which the built-in server does not replace, so use the container for chapter 9.
