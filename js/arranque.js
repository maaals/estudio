// Red de seguridad del arranque. Es un script clasico (no un modulo) a proposito: se ejecuta
// aunque los modulos de la app no puedan cargarse (p. ej. una version nueva a medio descargar,
// con un modulo que no casa con otro). Si a los 8 s js/app.js no ha marcado que ha arrancado,
// cambia «Cargando…» por un aviso con «Reintentar», que borra la copia de la app guardada en este
// dispositivo (no los datos) y vuelve a cargarla.

(function () {
  'use strict';

  var ESPERA_MS = 8000;
  var TOPE_LIMPIEZA_MS = 4000;
  var PREFIJO_CACHE = 'plan-estudio';

  function arrancada() {
    return document.documentElement.dataset.arranque === 'ok';
  }

  function nodo(etiqueta, clase, texto) {
    var n = document.createElement(etiqueta);
    if (clase) n.className = clase;
    if (texto) n.textContent = texto;
    return n;
  }

  // Quita el service worker de esta app y sus copias guardadas. Nunca tarda mas del tope.
  function limpiar() {
    var tareas = [];
    if ('serviceWorker' in navigator) {
      tareas.push(navigator.serviceWorker.getRegistration('./').then(function (registro) {
        return registro ? registro.unregister() : false;
      }));
    }
    if (typeof caches !== 'undefined') {
      tareas.push(caches.keys().then(function (nombres) {
        return Promise.all(nombres.filter(function (n) { return n.indexOf(PREFIJO_CACHE) === 0; })
          .map(function (n) { return caches.delete(n); }));
      }));
    }
    var todas = Promise.all(tareas.map(function (t) { return t.catch(function () { return null; }); }));
    var tope = new Promise(function (resolver) { setTimeout(resolver, TOPE_LIMPIEZA_MS); });
    return Promise.race([todas, tope]);
  }

  function avisar() {
    if (arrancada()) return;
    var vista = document.getElementById('vista');
    if (!vista) return;
    var boton = nodo('button', 'boton boton-primario', 'Reintentar');
    boton.type = 'button';
    boton.addEventListener('click', function () {
      boton.disabled = true;
      limpiar().then(function () { location.reload(); });
    });
    var acciones = nodo('div', 'vacio-acciones');
    acciones.appendChild(boton);
    var caja = nodo('div', 'vacio');
    caja.setAttribute('role', 'alert');
    caja.appendChild(nodo('h2', 'vacio-titulo', 'No se ha podido cargar la app'));
    caja.appendChild(nodo('p', 'vacio-texto', 'Puede que la conexión haya fallado mientras se descargaba una versión nueva. Tus datos están a salvo: pulsa «Reintentar» con conexión.'));
    caja.appendChild(acciones);
    vista.replaceChildren(caja);
  }

  setTimeout(avisar, ESPERA_MS);
})();
