import L from "leaflet";

/** Leaflet ends a zoom by a timer. When the page has been left by then, the end would look for the removed map. */
L.Map.addInitHook(function (this: L.Map & { _animatingZoom?: boolean }) {
  this.on("unload", () => {
    this._animatingZoom = false;
  });
});
