# Conversas do WhatsApp no CRM: como ligar o piloto

Nada aparece no app enquanto não houver um número ativo em `wa_numbers`.

1. **Provedor:** confirmar coexistência para números +55 e conectar o número (WhatsApp Business no celular).
2. **Banco:** no SQL Editor, rodar `whatsapp.sql` (depois de `schema.sql`; pode rodar de novo).
3. **Segredos** (Edge Functions › Secrets):
   - `WA_WEBHOOK_AUTH` = `usuario:senha`, com senha longa e aleatória
   - `WA_KEYS` = `{"<phone_number_id>":"<chave do provedor>"}`
   - `WA_API_URL` só se o provedor não for a 360dialog
4. **Funções:** publicar `wa-webhook` (verify_jwt desligado) e `wa-send` (verify_jwt ligado).
5. **Webhook no provedor:** `https://<projeto>.supabase.co/functions/v1/wa-webhook`, com o cabeçalho `Authorization: Basic <base64 de usuario:senha>`.
6. **App:** publicar a branch na `main`.
7. **Ligar:** `insert into wa_numbers(id,phone,label) values('<phone_number_id>','55DDDNUMERO','Nome do vendedor');`

Desligar: `update wa_numbers set active=false;`. As conversas ficam guardadas.

Limites do piloto: só texto (foto e áudio aparecem como aviso), sem modelos pagos após 24 horas, sem grupos, sem apagar conversas por prazo.
