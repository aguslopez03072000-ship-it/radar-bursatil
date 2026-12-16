# Los radares en un servidor propio

Reemplaza a Vercel: una máquina chica con Ubuntu atiende las dos páginas, las funciones de `/api` y la revisión de cada minuto. El código de los radares es el mismo, así que se puede volver a Vercel cuando se quiera.

- `servidor.js`: atiende un radar (`bursatil` o `tokens`). Corre un proceso por radar, cada uno con su bot y sus claves.
- `instalar.sh`: deja todo funcionando en Ubuntu. Se puede volver a correr para cambiar claves.

## Direcciones (desde el 16/12/2026)

- Radar bursátil: https://bursatil.157-151-157-152.sslip.io
- Radar de tokens: https://tokens.157-151-157-152.sslip.io

Salen de la dirección IP de la máquina: si se crea otra máquina, cambian y hay que actualizarlas en `.github/workflows/`, en los `INSTRUCCIONES.md` y en las tareas programadas de Claude.

## Regla importante: una sola revisión a la vez

Los dos radares guardan todo en la misma base Upstash. Si Vercel y este servidor revisan al mismo tiempo, se pueden repetir compras y avisos. Mientras se use este servidor, las tareas de cron-job.org quedan desactivadas. Para volver a Vercel: primero apagar acá (`sudo systemctl disable --now radar@bursatil radar@tokens`), después activar cron-job.org y por último abrir `/api/telegram?setup=1` en las direcciones de Vercel para devolverles los bots.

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

## Uso diario

- Los cambios de `main` se bajan solos cada minuto; un radar se reinicia solo si cambió su código.
- Estado: `systemctl status radar@tokens radar@bursatil`
- Registro: `journalctl -u radar@tokens -n 50`
- Si cambia `instalar.sh`, hay que volver a correrlo a mano.

Oracle puede detener las máquinas gratuitas que considera sin uso. Si pasa, se vuelve a encender desde su panel.
