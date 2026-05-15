# InterChat 🔒

Mensajería minimalista sobre HTTPS local. Solo el que tiene el link puede entrar.

---

## Requisitos

- Node.js instalado (`node -v` para verificar)
- Estar en la misma red WiFi que los demás

---

## Cómo correr

```bash
cd InterChat
node server.js
```

Eso es todo. Te va a dar el link en terminal.

---

## Cómo funciona

- El servidor genera un **secret de 6 caracteres** al arrancar
- El link lleva ese secret como parámetro: `https://192.168.x.x:4444/?s=abc123`
- Sin ese link exacto, nadie puede acceder (responde 403)
- Al entrar, escribes tu nombre y vas al chat
- Los mensajes son en tiempo real por WebSocket
- El historial de la sesión se guarda en memoria (se borra al reiniciar)

---

## Notas

- **Advertencia del navegador**: Va a decir "conexión no segura". Es normal porque el certificado es auto-firmado. Click en *Avanzado → Continuar de todas formas*.
- El servidor escucha en `0.0.0.0:4444` — accesible desde cualquier dispositivo en la red local.
- Para cambiar el puerto: edita `PORT` en `server.js`.

---

## Estructura

```
InterChat/
├── server.js    ← todo el servidor
├── cert.pem     ← certificado SSL auto-firmado
├── key.pem      ← clave privada
└── README.md
```
