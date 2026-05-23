# SIMRAV

Sistema Municipal Registro y Alerta de Vehiculos Robados.

## Ejecutar

```powershell
npm start
```

La aplicacion queda disponible en:

```text
http://localhost:8000
```

## Integraciones

- SIDPOL denuncias: `http://localhost:3000/api/sidpol/denuncias`
- SIMRAV proxy local: `http://localhost:8000/api/sidpol/denuncias`
- SQLite local: `simrav.sqlite3`

La base SQLite se crea automaticamente al iniciar el servidor y no se versiona.
