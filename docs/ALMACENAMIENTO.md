# Almacenamiento y miniaturas

## Preparar el catálogo

Las cargas de SVS compatibles y fotografías generan una miniatura JPEG privada de hasta 360 píxeles por lado y menos de 128 KiB. Se guarda en `metadata/portal/thumbnails/`, identificada por objeto y generación. Al abrir una lámina antigua como administrador o editor se intenta crear la miniatura si falta.

Para adelantar el proceso, usa **Más acciones de la carpeta → Preparar miniaturas** con la cuenta inicial. Se revisan los archivos de la vista actual, incluidos los resultados de una búsqueda. En una carpeta normal las subcarpetas se procesan por separado. Puedes detener la tarea al terminar el archivo en curso y repetirla. Se reutilizan las miniaturas existentes.

Hazlo preferiblemente mientras los originales estén en Standard. Generar la vista previa requiere leer parte del original y puede generar costes. El catálogo muestra un icono si falta la miniatura, incluso en los enlaces de invitado. La cuadrícula nunca solicita el original de una lámina para rellenar un icono.

El generador de SVS utiliza el nivel más pequeño de una pirámide TIFF JPEG compatible y excluye etiquetas y macros. Omite vistas incompatibles o demasiado grandes. Revisa siempre los datos visibles en el propio tejido. Al restaurar se conserva la miniatura. El borrado definitivo de una carga también retira su miniatura.

## Autoclass desde Cloud Shell

Usa un clon actualizado de la versión 0.6.5 o posterior para administrar o desinstalar una instalación con miniaturas. Actualiza primero el servicio para evitar que versiones anteriores del visor lean originales al mostrar tarjetas.

| Objetivo | Comando |
| --- | --- |
| Consultar el estado | `npm run autoclass` |
| Simular sin modificar | `npm run autoclass -- --modo archive --plan` |
| Habilitar hasta Archive | `npm run autoclass -- --modo archive` |
| Limitar a Nearline | `npm run autoclass -- --modo nearline` |
| Desactivar | `npm run autoclass -- --modo desactivar` |

Añade `--perfil segundo` después del separador `--` si usas otro perfil. En servidores sin perfil, proporciona los cuatro datos explícitos. Sustituye los valores en mayúsculas y ejecuta primero la simulación.

```bash
npm run autoclass -- --modo archive --plan --proyecto PROYECTO --region REGION --servicio SERVICIO --bucket BUCKET
```

Revisa la cuenta, el servicio y el destino. La operación afecta a **todo el bucket**, incluidos los datos de otras aplicaciones si se comparte. Para aplicar el cambio quita `--plan` y escribe la frase solicitada. Se necesitan permisos de consulta del proyecto y servicio y para consultar y actualizar el bucket. El visor sigue sin permisos de administración de Storage.

## Cómo se calcula el ahorro

Con Archive como destino final, los objetos elegibles pasan a Nearline, Coldline y Archive tras 30, 90 y 365 días sin lectura. Una lectura de datos, incluso parcial, puede devolver el objeto a Standard. Con Nearline como destino final solo se usa el primer escalón. Los objetos de menos de 128 KiB permanecen en Standard.

Google cobra la gestión y puede cobrar la activación, las operaciones y el tráfico. Desactivar Autoclass conserva la clase de cada objeto y vuelven a aplicarse las tarifas ordinarias. Consulta [Autoclass](https://cloud.google.com/storage/docs/autoclass) y los [precios de Cloud Storage](https://cloud.google.com/storage/pricing) para tu región.
