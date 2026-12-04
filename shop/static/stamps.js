// Render stamps: every page and fragment ends with "<name> · rendered <time> by <origin language>".
// They are hidden unless this switch is on. It is client-side only (a class on <html> and
// localStorage), so it never reaches the edge and never changes a cache key.
(function () {
  var KEY = 'edge-supply-stamps';
  var root = document.documentElement;
  if (localStorage.getItem(KEY) === 'on') root.classList.add('stamps');
  document.addEventListener('DOMContentLoaded', function () {
    document.querySelectorAll('.stamps-switch').forEach(function (box) {
      box.checked = root.classList.contains('stamps');
      box.addEventListener('change', function () {
        root.classList.toggle('stamps', box.checked);
        localStorage.setItem(KEY, box.checked ? 'on' : 'off');
      });
    });
  });
})();
