# Despliegue en Firebase

La web estática se sirve desde **Firebase Hosting** (`web/`). El motor en Python
corre en **Cloud Run** (servicio `psychohistory-api`, región `europe-west1`) y
Hosting le reenvía todo lo que va a `/api/**`. Los análisis se guardan en
**Firestore** (colección `analyses`), al que solo accede el backend.

## Requisitos (una sola vez)

1. Proyecto de Firebase en el plan **Blaze** (Cloud Run lo requiere).
2. Herramientas: `gcloud` y `firebase-tools` (`npm i -g firebase-tools`).
3. Activar Firestore en la consola de Firebase (modo nativo, región `eur3` o `europe-west1`).
4. El ID del proyecto (`psychohistory-engine`) ya está en `.firebaserc`.

```bash
export PROJECT_ID=psychohistory-engine
gcloud auth login
gcloud config set project $PROJECT_ID
gcloud services enable run.googleapis.com cloudbuild.googleapis.com \
  artifactregistry.googleapis.com firestore.googleapis.com
firebase login
```

## Desplegar

```bash
# 1. Backend en Cloud Run (construye la imagen con el Dockerfile)
gcloud run deploy psychohistory-api --source . --region europe-west1 \
  --allow-unauthenticated --memory 1Gi --cpu 1 --max-instances 3 --timeout 900

# 2. Web estática + reglas de Firestore
firebase deploy --only hosting,firestore:rules
```

La cuenta de servicio por defecto de Cloud Run ya tiene permiso para escribir en
Firestore del mismo proyecto.

## Login con Google y límite de análisis

1. Firebase console > Authentication > Comenzar > Método de acceso > **Google** > Habilitar.
2. Al desplegar el backend, indica quién no tiene límite (el email no se guarda en el repo):

```bash
gcloud run deploy psychohistory-api --source . --region europe-west1 \
  --allow-unauthenticated --memory 1Gi --cpu 1 --max-instances 3 --timeout 900 \
  --update-env-vars ADMIN_EMAILS=tu-email@gmail.com
```

Las variables de entorno se conservan en los siguientes despliegues. Opcional:
`FREE_ANALYSES` (análisis por usuario, por defecto 1). Los usuarios se registran
en Firestore, colección `users` (primera y última visita, visitas, análisis), y
el administrador los ve en la pantalla **Usuarios**.

## Desarrollo local

```bash
pip install -e ".[web,dev]"
AUTH_DISABLED=1 uvicorn api.main:app --reload --port 8000
# abre http://localhost:8000  (sin login, como administrador; datos en memoria)
```

## Despliegue automático desde GitHub

`.github/workflows/deploy.yml` despliega todo en cada push a `main` (o a mano
desde la pestaña Actions). Solo se activa cuando existen:

- Variable del repositorio `GCP_PROJECT_ID` (Settings > Secrets and variables > Actions > Variables).
- Secreto `GCP_SA_KEY`: clave JSON de una cuenta de servicio con los roles
  Cloud Run Admin, Cloud Build Editor, Artifact Registry Administrator,
  Service Account User, Firebase Hosting Admin, Firebase Rules Admin y Storage Admin.
