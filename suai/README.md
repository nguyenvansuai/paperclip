# Sự AI – Paperclip

Bản Paperclip của Sự AI cho học viên (paperclip.suai.vn).

## Thay đổi so với Paperclip gốc

| Tính năng | Ở đâu |
|---|---|
| Logo, avatar, favicon Sự AI | `ui/public/suai`, `ui/src/components/SuaiBrand.tsx` |
| Agent chỉ chạy qua API (FreeLLMAPI), không chạy CLI/shell trên server | `server/src/adapters/suai-llm`, `SUAI_ALLOWED_ADAPTERS` |
| Tự tạo công ty mẫu khi học viên đăng ký | `server/src/services/suai-provisioning.ts`, `suai/template` |
| Hạn mức token theo công ty (độc lập ngân sách USD) | `server/src/services/suai-quota.ts`, `GET /api/companies/:id/suai/token-quota` |

Mọi tính năng chỉ bật khi đặt biến môi trường `SUAI_*` (xem `.env.example`).

## Build image

GitHub Actions `.github/workflows/suai-image.yml` build `Dockerfile.suai` thành
`ghcr.io/nguyenvansuai/paperclip-suai:latest` mỗi khi push nhánh `suai`.

## Cài đặt

```sh
mkdir -p /opt/paperclip && cd /opt/paperclip
# copy docker-compose.yml + .env.example vào đây, đổi .env.example thành .env và điền secrets
docker compose up -d
```

Tạo admin đầu tiên: đăng ký tài khoản trên web, rồi:

```sh
docker compose exec db psql -U paperclip -d paperclip -c \
  "INSERT INTO instance_user_roles (user_id, role) SELECT id, 'instance_admin' FROM \"user\" WHERE email='EMAIL_CUA_BAN' ON CONFLICT DO NOTHING;"
```

## Sửa công ty mẫu

Sửa file trong `suai/template` (định dạng agentcompanies/v1) rồi push, hoặc mount
thư mục khác vào container và đặt `SUAI_TEMPLATE_DIR`.
