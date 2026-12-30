# CW2 Video App (COM769)

Scalable, cloud-native video-sharing web app deployed on Microsoft Azure.
Architecture: microservices (user, video, processing) communicating over REST and an Azure Storage Queue, each owning its own data.
COM769 Scalable Advanced Software Solutions, Ulster University (QA Higher Education).

## Structure
| Folder | What |
|---|---|
| `services/user-service/` | Microservice: register, login, creator/consumer roles (port 3001) |
| `services/video-service/` | Microservice: upload, feed, search, comments, ratings (port 3002) |
| `services/processing-service/` | Microservice: queue worker for transcoding, thumbnails, Video Indexer (port 3003) |
| `web/` | HTML/CSS/JS frontend (Azure Static Web Apps) |
| `k8s/` | Kubernetes manifests for local orchestration demo |
| `.github/workflows/` | CI/CD pipeline |
| `docs/` | Diagrams, notes, load-test results |

## Run locally
Each service (example: video-service):
```bash
cd services/video-service
npm install
npm test
npm run dev        # http://localhost:3002/health
```

With Docker:
```bash
docker compose up --build
```

## Acknowledgements
Built with AI assistance (Claude) for scaffolding and debugging, acknowledged per Ulster University's Gen AI guidance.
