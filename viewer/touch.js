// Equipos que se manejan principalmente con el dedo: tabletas y teléfonos.
// Un PC no la cumple, aunque tenga pantalla táctil además del ratón. touch.css usa la misma condición.
export const touch = matchMedia('(pointer:coarse)');
