# Los radares en un servidor propio

Reemplaza a Vercel: una máquina chica con Ubuntu atiende las dos páginas, las funciones de `/api` y la revisión de cada minuto. El código de los radares es el mismo, así que se puede volver a Vercel cuando se quiera.

- `servidor.js`: atiende un radar (`bursatil` o `tokens`). Corre un proceso por radar, cada uno con su bot y sus claves.
- `actualizador.sh`: instala lo que baja los cambios de `main` cada minuto. Se puede correr solo: no toca claves ni memoria y no reinicia los radares.
- `revisar.js`: prueba el código nuevo antes de que el servidor lo use (ver "Uso diario").
- `instalar.sh`: deja todo funcionando en Ubuntu. Se puede volver a correr para cambiar claves.
- `memoria.js` y `memoria.sh`: pasan la memoria de Upstash a la propia máquina (ver abajo).

## Direcciones (desde el 16/12/2026)

- Radar bursátil: https://bursatil.157-151-157-152.sslip.io
- Radar de tokens: https://tokens.157-151-157-152.sslip.io

Salen de la dirección IP de la máquina: si se crea otra máquina, cambian y hay que actualizarlas en `.github/workflows/`, en los `INSTRUCCIONES.md` y en las tareas programadas de Claude.

## Regla importante: una sola revisión a la vez

Los dos radares guardan todo en la misma base Upstash. Si Vercel y este servidor revisan al mismo tiempo, se pueden repetir compras y avisos. Mientras se use este servidor, las tareas de cron-job.org que hacen la revisión quedan desactivadas. Para volver a Vercel: primero apagar acá (`sudo systemctl disable --now radar@bursatil radar@tokens`), después activar cron-job.org y por último abrir `/api/telegram?setup=1` en las direcciones de Vercel para devolverles los bots.

## Control desde afuera

cron-job.org llama a `/api/health` y avisa por mail si falla. Es el control que sigue funcionando si se apaga la máquina entera, y queda activado: no revisa el mercado, así que no repite compras ni avisos.

## Crear la máquina (Oracle Cloud, Always Free)

1. Cuenta en oracle.com/cloud/free. La región no se puede cambiar después: US East (Ashburn), la misma zona donde corría Vercel.
2. Compute > Instances > Create instance. Imagen Ubuntu 24.04, shape `VM.Standard.E2.1.Micro` (tiene que decir "Always Free-eligible"), con dirección IPv4 pública. Guardar la clave privada (SSH).
3. En la red de la máquina (Subnet > Security List), agregar dos reglas de entrada desde `0.0.0.0/0`, TCP: puertos 80 y 443.
4. Entrar: `ssh -i <clave> ubuntu@<dirección>`.
5. Instalar:

```
curl -fsSL https://raw.githubusercontent.com/aguslopez03072000-ship-it/radar-bursatil/main/servidor/instalar.sh -o instalar.sh
sudo bash instalar.sh
```

Pide las claves que estaban en Vercel y al final muestra las direcciones nuevas (`https://bursatil.<ip>.sslip.io` y `https://tokens.<ip>.sslip.io`). Con un dominio propio: `sudo RADAR_DOMINIO=midominio.com bash instalar.sh`.

6. Abrir una vez `/api/telegram?setup=1` en cada dirección para conectar los bots.

Las claves quedan solo en la máquina, en `/etc/radar/`. Nunca van al repositorio, que es público.

## Memoria en la propia máquina

Upstash gratis permite 500.000 operaciones por mes y los dos radares, revisando cada minuto, gastan bastante más. Después de instalar:

```
sudo bash /opt/radar/servidor/memoria.sh
```

Instala Redis (solo accesible desde la máquina), frena los radares un momento, copia todo, compara clave por clave y recién ahí los cambia de base. Si algo falla, vuelven a arrancar con Upstash. Cada día guarda en Upstash un respaldo comprimido (`radar:respaldo`, una operación).

- Volver a cargar el respaldo en una máquina nueva: con la memoria local vacía y los radares apagados, `node memoria.js restaurar` con las variables de `/etc/radar/memoria.env`.
- Volver a Vercel: Upstash tiene los datos del día del cambio más el respaldo; hay que copiar los datos de vuelta antes de prenderlo.

## Uso diario

- Los cambios de `main` se bajan solos cada minuto; un radar se reinicia solo si cambió su código.
- Antes de usar código nuevo se prueba (`revisar.js`): que cargue y que los dos radares arranquen. Después de reiniciar, el bursátil tiene que responder en `/api/health?dry=1` (no manda avisos) y el de tokens en `/api/data`. Solo cuenta que arranquen y respondan: que BingX, Telegram o la memoria estén caídos no hace volver atrás. Una versión que falló no se vuelve a probar. Si algo falla, queda o vuelve la versión anterior, los datos y las órdenes se actualizan igual y llega un aviso por Telegram. No detecta errores de cálculo, ni una revisión que falla con el radar respondiendo (de eso avisa `/api/health`). Se ve con `journalctl -u radar-actualizar -n 50`.
- Si una versión quedó rechazada por algo que no era del código, se vuelve a probar con `sudo rm /etc/radar/rechazado` y el próximo cambio en `main`.
- Estado: `systemctl status radar@tokens radar@bursatil`
- Registro: `journalctl -u radar@tokens -n 50`
- Si cambia `instalar.sh`, hay que volver a correrlo a mano. Si cambia `actualizador.sh`, alcanza con correr ese:

```
curl -fsSL https://raw.githubusercontent.com/aguslopez03072000-ship-it/radar-bursatil/main/servidor/actualizador.sh -o actualizador.sh && sudo bash actualizador.sh
```

Oracle puede detener las máquinas gratuitas que considera sin uso. Si pasa, se vuelve a encender desde su panel.
