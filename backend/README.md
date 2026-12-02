# Backend do painel SL Contabilidade

## Publicar com PostgreSQL no Supabase

1. Crie um projeto dedicado ao painel e desative a Data API nas configurações do Supabase. O FastAPI usa a conexão PostgreSQL diretamente. As tabelas também têm RLS sem políticas para acesso público.
2. Em **Connect** no Supabase, copie a URI do **Transaction pooler** para `DATABASE_URL` no ambiente de produção da Vercel. Substitua o marcador pela senha do banco codificada para URL e acrescente `?sslmode=require` à URI. Mantenha a variável no servidor. Para o primeiro cadastro pelo terminal, use a URI do **Session pooler** com SSL, no mesmo banco e com o mesmo usuário. As tabelas são criadas pelo backend conforme necessário.
3. No projeto Vercel conectado a `CA10V1ANA/SL-contabilidade-painel`, configure `SL_SECURE_COOKIES=1`. Defina `SL_TRUSTED_ORIGINS` com a origem HTTPS do painel, sem caminho. Para usar mais de uma origem durante a troca de domínio, separe-as por vírgula. Mantenha `SL_ALLOW_LOCAL_SETUP` desativado. Use um banco separado em Preview quando for preciso testar deploys com persistência.
4. Crie a primeira conta com o comando da seção abaixo, apontando `DATABASE_URL` para o Supabase do painel. Após publicar, confirme `/api/health`, entre com a primeira conta e cadastre o segundo proprietário com perfil **Administrador**. Confirme a troca obrigatória da senha temporária e o acesso dos dois. Use um banco novo sem executar `backend.seed_demo`.

Se o FastAPI passar para um VPS, o mesmo projeto Supabase pode continuar hospedando o banco. No novo domínio, sirva a interface e `/api` na mesma origem HTTPS e atualize `SL_TRUSTED_ORIGINS` e, se houver recuperação por e-mail, `SL_PUBLIC_URL`.

## Rodar localmente

Requisitos: Node.js 22.12+ ou 24, Python 3.12+ e PostgreSQL 17. O Docker Compose pode iniciar o banco local.

No primeiro terminal, na pasta do projeto:

```powershell
docker compose up -d --wait db
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

Para usar um PostgreSQL já disponível, configure `DATABASE_URL` antes de iniciar o FastAPI. O usuário do banco de demonstração precisa criar as tabelas na primeira execução. O Compose usa a porta `5433` no computador e mantém os dados em um volume.

Em outro terminal:

```powershell
npm ci
npm run dev
```

Abra [o painel local](http://127.0.0.1:5173). A API tem [documentação interativa](http://127.0.0.1:8000/docs) e uma [verificação de saúde do PostgreSQL](http://127.0.0.1:8000/api/health). Para compilar a interface, use `npm run build`.

## Configurar o primeiro acesso

Em uma instalação nova, crie a conta inicial em um terminal interativo. O comando solicita a senha sem exibi-la:

```powershell
.\.venv\Scripts\python.exe -m backend.manage_users create-admin --name "Nome da pessoa responsável" --email "conta@empresa.com.br"
```

Para configurar a conta pelo navegador **em localhost**, inicie o FastAPI com `SL_ALLOW_LOCAL_SETUP=1` e selecione **Criar primeiro administrador** na tela de login. A configuração pelo navegador vem desativada e só fica disponível enquanto o banco estiver sem usuários.

Entre com a primeira conta e abra **Administração → Usuários e acessos** para cadastrar as demais pessoas. A senha temporária será trocada no primeiro acesso. O servidor limita a instalação a três contas, incluindo contas desativadas. A administração pode alterar perfis, desativar contas e redefinir senhas temporárias. Cada pessoa pode trocar a própria senha em **Minha conta**.

Em **Minha conta**, o usuário também pode alterar o e-mail de acesso confirmando a senha atual. A mudança encerra as outras sessões e invalida links de recuperação anteriores. Em **Usuários e acessos**, um administrador pode excluir outra conta após confirmar. A exclusão encerra as sessões daquela conta, libera uma vaga e preserva os registros e históricos do painel.

Senhas novas e temporárias devem ter de 12 a 128 caracteres e incluir uma maiúscula, uma minúscula, um número e um símbolo. As senhas existentes continuam válidas até serem alteradas.

| Perfil | Acesso |
| --- | --- |
| Administrador | Consulta e edita financeiro e operação. Gerencia usuários e consulta alterações. |
| Financeiro | Consulta e edita o financeiro. Consulta clientes, atendimentos e agenda. |
| Operacional | Consulta e edita clientes, atendimentos e agenda. A API mantém os dados financeiros fora deste perfil. |
| Gestor | Consulta financeiro, relatórios e operação. |

Os registros novos de auditoria recebem o usuário autenticado no servidor. As sessões expiram após oito horas e são revogadas ao sair. Redefinir a senha, desativar a conta ou mudar o perfil encerra as sessões dessa pessoa.

## Recuperação de senha

**Esqueci minha senha** solicita um link de uso único, válido por 30 minutos. A tela confirma a solicitação da mesma forma para qualquer e-mail válido. A redefinição encerra as sessões da conta.

Para habilitar o envio, configure estas variáveis no ambiente do FastAPI:

| Variável | Valor |
| --- | --- |
| `SL_PUBLIC_URL` | Endereço do painel usado nos links. Use HTTPS na instalação compartilhada. |
| `SL_SMTP_HOST` | Host do provedor de e-mail. |
| `SL_SMTP_SECURITY` | `starttls` (padrão) ou `ssl`. |
| `SL_SMTP_PORT` | Porta do provedor. O padrão é 587 com STARTTLS ou 465 com SSL. |
| `SL_SMTP_USER` e `SL_SMTP_PASSWORD` | Credenciais do provedor, mantidas no ambiente do servidor. |
| `SL_SMTP_FROM` | Endereço de remetente autorizado pelo provedor. |

Quando o envio estiver indisponível, o administrador pode gerar uma senha temporária em **Administração → Usuários e acessos**. Se a conta afetada for a de um administrador, a pessoa com acesso ao terminal do servidor e ao PostgreSQL pode seguir o procedimento abaixo. A senha é pedida sem exibição:

```powershell
.\.venv\Scripts\python.exe -m backend.manage_users reset-password --email "conta@empresa.com.br"
```

## Fluxos disponíveis

- Visão de caixa com filtros de período, conta e data de posição. Gráficos de fluxo de caixa e carteira a receber com acesso aos lançamentos que compõem os valores.
- Cobranças, contas a pagar e movimentações. Lançamentos, baixas integrais ou parciais, conferência, estorno com motivo e trilha de alterações.
- Clientes e empresas, atendimentos, catálogo de serviços, checklist de abertura, prazos e agenda.
- Relatórios de recebimentos, vencidos e posição de caixa.

As baixas registram valores em centavos e refletem pagamentos já realizados. O painel acompanha o caixa da SL e suas próprias cobranças e despesas.

## Dados fictícios e uso com a equipe

Para preencher um banco de demonstração vazio com empresas e lançamentos fictícios, rode `python -m backend.seed_demo` no ambiente Python do projeto. O comando requer Node.js e preserva bancos que já têm dados.

Para uma instalação compartilhada, sirva frontend e API na mesma origem, com HTTPS, defina `SL_SECURE_COOKIES=1` e use um `DATABASE_URL` próprio. Se um proxy termina o HTTPS, preserve o host público, configure a origem externa em `SL_TRUSTED_ORIGINS` e habilite o reconhecimento do protocolo apenas para o proxy confiável. Mantenha a configuração inicial pelo navegador desativada, e configure backups com restauração testada.
