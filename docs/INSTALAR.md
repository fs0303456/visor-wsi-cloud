# Instalar Visor WSI en Google Cloud

## Prepara el proyecto

Usa un proyecto dedicado con facturación activa. Necesitas permisos para habilitar APIs, asignar permisos de IAM, crear cuentas de servicio y administrar Cloud Run, Cloud Build, Artifact Registry, Cloud Storage y Secret Manager.

Comprueba que tu organización permita una URL pública de Cloud Run. El visor controla el acceso con usuario y contraseña. Los archivos se guardan en un bucket privado.

## Inicia la instalación

En la terminal de Cloud Shell, dentro de la carpeta que contiene `package.json`, ejecuta

```bash
npm run instalar
```

Autoriza Cloud Shell cuando lo solicite. Introduce el **ID del proyecto** (no el nombre visible), una región disponible para Cloud Run y Storage, el nombre del servicio y el usuario administrador. Pulsa Intro para aceptar los valores entre corchetes.

Si quieres revisar el destino sin crear recursos, usa primero `npm run instalar -- --plan`.

## Confirma y guarda el acceso

Comprueba la cuenta y la región antes de confirmar con el ID del proyecto. A partir de este paso pueden generarse costes.

Guarda la contraseña en un gestor y escribe `GUARDADA`. Espera a que termine la compilación. Si se interrumpe, vuelve a ejecutar el comando con el mismo perfil para retomar la instalación.

## Verifica el visor y el almacenamiento

Abre la URL que imprime la terminal, inicia sesión y sube un SVS de prueba sin datos personales. Comprueba que puedes abrirlo, hacer zoom y volver al catálogo.

El instalador conserva la clase de almacenamiento configurada. En un bucket nuevo se usa Standard. Para revisar Autoclass sin cambiar nada, ejecuta `npm run autoclass -- --modo archive --plan`. Consulta [la guía de almacenamiento](ALMACENAMIENTO.md) antes de activarlo.

Guarda una copia privada de `~/.config/visor-wsi/visor.json`. El perfil identifica los recursos para futuras actualizaciones y desinstalaciones. No contiene una copia de las láminas ni de la contraseña.

Para una segunda instalación usa otro nombre de servicio y un perfil distinto, por ejemplo `npm run instalar -- --perfil segundo`. Añade también `-- --perfil segundo` a los comandos de actualización y desinstalación de ese servidor.
