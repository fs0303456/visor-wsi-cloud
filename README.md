# Visor WSI · 0.6.5

Explora láminas digitales SVS en el navegador con zoom, rotación, escala y regla micrométrica cuando hay calibración. Organiza las láminas y las fotografías en carpetas y comparte una carpeta mediante un enlace revocable.

Cada instalación empieza con un catálogo vacío. Tú administras el servicio, los archivos y las cuentas en tu propio proyecto de Google Cloud.

## Instalar en Google Cloud

Necesitas un proyecto con facturación y permisos para administrar sus recursos. La compilación, el almacenamiento y el uso del servicio pueden generar costes.

<!-- cloud-shell -->
[![Abrir en Google Cloud Shell](https://gstatic.com/cloudssh/images/open-btn.svg)](https://shell.cloud.google.com/cloudshell/editor?cloudshell_git_repo=https://github.com/fs0303456/visor-wsi-cloud.git&cloudshell_git_branch=main&cloudshell_tutorial=docs/INSTALAR.md)
<!-- /cloud-shell -->

El botón abre el código y la [guía de instalación](docs/INSTALAR.md) en Cloud Shell. En la terminal del repositorio ejecuta

```bash
npm run instalar
```

Revisa el destino, confirma el proyecto y guarda la contraseña inicial. Al finalizar recibirás la URL del visor. La página de acceso es pública y el catálogo requiere iniciar sesión.

## Primeros pasos

- Crea una carpeta y arrastra una lámina SVS para subirla. Abre la lámina para comprobar la navegación y la escala.
- Desde **Usuarios**, la cuenta inicial puede conceder lectura o edición de **todo el catálogo**. Para limitar el acceso a una carpeta, usa **Compartir**.
- Quien tenga el enlace podrá consultar la carpeta. Los nombres se muestran por defecto, también en nuevas cargas. Si contienen datos personales, desmarca **Mostrar nombres de las láminas** antes de crear el enlace. Revisa también las imágenes y los nombres de las carpetas.
- La papelera permite restaurar elementos. El borrado definitivo de archivos está desactivado en la instalación estándar.

## Mantener el servidor

Usa la misma cuenta de Cloud Shell y un clon del mismo repositorio. Conserva una copia privada del perfil `~/.config/visor-wsi/visor.json` y respalda los datos por separado.

| Operación | Comando |
| --- | --- |
| Instalar la última versión estable conservando el almacenamiento y las cuentas | `npm run actualizar` |
| Consultar los recursos que se retirarían sin borrarlos | `npm run desinstalar -- --plan` |
| Desinstalar tras revisar el plan y confirmar | `npm run desinstalar` |

**La desinstalación elimina los datos de la instalación**, incluidas las láminas y las cuentas. El proyecto y los recursos compartidos de compilación se conservan.

## Almacenamiento y miniaturas

La vista de tarjetas solo consulta miniaturas privadas. Para preparar archivos antiguos, abre **Más acciones de la carpeta → Preparar miniaturas** con la cuenta inicial. Hazlo antes de activar Autoclass si quieres evitar que esos originales vuelvan a Standard.

Autoclass es opcional y afecta a todo el bucket. En Cloud Shell, consulta el estado con `npm run autoclass` y simula el cambio con `npm run autoclass -- --modo archive --plan`. Consulta [opciones, costes y servidores sin perfil](docs/ALMACENAMIENTO.md) antes de confirmar.

## Probar en tu equipo

Con Node.js 22.12 o posterior, desde la carpeta del proyecto ejecuta

```bash
npm ci
npm run build
npm start
```

Abre [localhost:8000](http://127.0.0.1:8000) y elige **Abrir archivo local**. En Windows también puedes usar `Iniciar-visor.cmd`. El modo local se inicia sin contraseña por defecto. Mantenlo limitado a tu equipo.

Para comprobar el código, ejecuta `npm run check` y, con Chrome instalado, `npm run test:browser`. Si mantienes otra copia en GitHub, `npm run boton -- main` regenera el botón para su repositorio de origen.

## Licencia

Pendiente de definición.
