# Backend do painel SL Contabilidade

## Publicar com PostgreSQL no Supabase

1. Crie um projeto dedicado ao painel e desative a Data API nas configurações do Supabase. O FastAPI usa a conexão PostgreSQL diretamente. As tabelas também têm RLS sem políticas para acesso público.
2. Em **Connect** no Supabase, copie a URI do **Transaction pooler** para `DATABASE_URL` no ambiente de produção da Vercel. Substitua o marcador pela senha do banco codificada para URL e acrescente `?sslmode=require` à URI. Mantenha a variável no servidor. Para o primeiro cadastro pelo terminal, use a URI do **Session pooler** com SSL, no mesmo banco e com o mesmo usuário. As tabelas são criadas pelo backend conforme necessário.
3. No projeto Vercel conectado a `CA10V1ANA/SL-contabilidade-painel`, configure `SL_SECURE_COOKIES=1`. Defina `SL_TRUSTED_ORIGINS` com a origem HTTPS do painel, sem caminho. Para usar mais de uma origem durante a troca de domínio, separe-as por vírgula. Mantenha `SL_ALLOW_LOCAL_SETUP` desativado. Use um banco separado em Preview quando for preciso testar deploys com persistência.
4. Configure `SL_MFA_ENCRYPTION_KEY` como variável sensível em Produção. Use uma chave diferente no ambiente que tiver banco de homologação. Crie a primeira conta com o comando da seção abaixo, apontando `DATABASE_URL` para o Supabase do painel. Na implantação de teste, confirme `/api/health`. Cada administrador configura seu próprio autenticador no primeiro acesso. Use um banco novo sem executar `backend.seed_demo` quando for uma instalação nova.

Se o FastAPI passar para um VPS, o mesmo projeto Supabase pode continuar hospedando o banco. No novo domínio, sirva a interface e `/api` na mesma origem HTTPS e atualize `SL_TRUSTED_ORIGINS`. Preserve a chave de MFA usada com esse banco.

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

Antes de iniciar a API local, gere `SL_MFA_ENCRYPTION_KEY` em um gerenciador de segredos de desenvolvimento. O valor é uma chave Fernet de 32 bytes, codificada em base64 URL-safe. No PowerShell, para experimentar com um banco descartável, rode `$env:SL_MFA_ENCRYPTION_KEY = (.\.venv\Scripts\python.exe -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())")`. Use a mesma chave entre reinícios quando reutilizar o banco.

Em outro terminal:

```powershell
npm ci
npm run dev
```

Abra [o painel local](http://127.0.0.1:5173). Use a [verificação de saúde do PostgreSQL](http://127.0.0.1:8000/api/health). Para habilitar a [documentação interativa](http://127.0.0.1:8000/docs) em desenvolvimento, defina `SL_ENABLE_API_DOCS=1` antes de iniciar a API em localhost. Para compilar a interface, use `npm run build`.

## Configurar o primeiro acesso

Em uma instalação nova, crie a conta inicial em um terminal interativo. O comando solicita a senha sem exibi-la:

```powershell
.\.venv\Scripts\python.exe -m backend.manage_users create-admin --name "Nome da pessoa responsável" --email "conta@empresa.com.br"
```

Para configurar a conta pelo navegador **em localhost**, inicie o FastAPI com `SL_ALLOW_LOCAL_SETUP=1` e selecione **Criar primeiro administrador** na tela de login. A configuração pelo navegador vem desativada e só fica disponível enquanto o banco estiver sem usuários.

Entre com a primeira conta e abra **Administração → Usuários e acessos** para cadastrar as demais pessoas. A senha temporária será trocada no primeiro acesso. O servidor limita a instalação a três contas, incluindo contas desativadas. A administração pode alterar perfis, desativar contas e redefinir senhas temporárias. Cada pessoa pode trocar a própria senha em **Minha conta**.

Em **Minha conta**, o usuário também pode alterar o e-mail de acesso confirmando a senha atual. A mudança encerra as outras sessões. Em **Usuários e acessos**, um administrador pode excluir outra conta após confirmar. A exclusão encerra as sessões daquela conta, libera uma vaga e preserva os registros e históricos do painel.

Senhas novas e temporárias devem ter de 12 a 128 caracteres e incluir uma maiúscula, uma minúscula, um número e um símbolo. As senhas existentes continuam válidas até serem alteradas.

| Perfil | Acesso |
| --- | --- |
| Administrador | Consulta e edita financeiro e operação. Gerencia usuários e consulta alterações. |
| Financeiro | Consulta e edita o financeiro. Consulta clientes, atendimentos e agenda. |
| Operacional | Consulta e edita clientes, atendimentos e agenda. A API mantém os dados financeiros fora deste perfil. |
| Gestor | Consulta financeiro, relatórios e operação. |

Os registros novos de auditoria recebem o usuário autenticado no servidor. As sessões completas expiram após oito horas e são revogadas ao sair. Redefinir a senha, desativar a conta ou mudar o perfil revoga as sessões dessa pessoa. O coletor de logs pode acompanhar eventos `security_event` do logger `backend.security`. Habilite o nível `INFO` para incluir o resultado dos logins e limite o acesso e a retenção dos logs.

## Origem e dados de contratos

Na Vercel ou quando `SL_SECURE_COOKIES=1`, inclua em `SL_TRUSTED_ORIGINS` cada origem HTTPS de onde a equipe entra no painel. Escritas e login exigem uma origem autorizada. Configure as origens de produção e de homologação em ambientes separados, com bancos distintos. A documentação interativa e a criação do administrador pelo navegador ficam indisponíveis nesses ambientes.

Para gerar contratos no painel autenticado, configure `SL_CONTRACT_ISSUER` como variável privada do servidor. Seu valor é um objeto JSON com `name`, `cnpj`, `address` e `representative`, todos textos com os dados oficiais. O backend entrega essa informação apenas para Administrador e Operacional. A interface de demonstração usa dados fictícios.

### Verificações de segurança

Execute `python -m unittest discover -s tests -p 'test_*.py'` na raiz do projeto. A suíte cobre isolamento por perfil, bloqueio de origens e limites da API, campos dos registros e trilha de auditoria. Para incluir login, sessão e MFA, defina `SL_TEST_DATABASE_URL` com a conexão de um PostgreSQL local descartável. A suíte de integração cria um esquema temporário próprio.

Antes de publicar, teste as origens configuradas, o MFA dos administradores, os contratos e a restauração de backup em homologação. Valide também os registros já existentes no banco, especialmente se houve gravação direta pela API ou pelo PostgreSQL. A validação agora exige os campos previstos pelo painel.

## Autenticação em dois fatores e recuperação de acesso

O perfil Administrador exige um código do aplicativo autenticador depois da senha. No primeiro acesso, o painel mostra um QR Code e, após a confirmação, os códigos de recuperação de uso único. Cada administrador precisa guardá-los em local privado. Se perder o dispositivo, pode entrar com sua senha e um código de recuperação.

Para redefinir uma senha, a pessoa deve procurar o administrador ou responsável pelo painel. Um administrador pode definir uma senha temporária em **Administração → Usuários e acessos**. Se necessário, o operador autorizado do servidor e do PostgreSQL pode redefinir a senha de um administrador pelo terminal. O comando solicita a nova senha temporária sem exibi-la e preserva o segundo fator cadastrado.

```powershell
.\.venv\Scripts\python.exe -m backend.manage_users reset-password --email "conta@empresa.com.br"
```

Se um administrador perder o autenticador e todos os códigos de recuperação, o operador autorizado deve confirmar a identidade por um canal conhecido antes de executar `python -m backend.manage_users reset-mfa --email "conta@empresa.com.br"`. Esse comando invalida o autenticador e as sessões, define uma senha temporária e exige novo cadastro do autenticador.

## Fluxos disponíveis

- Visão de caixa com filtros de período, conta e data de posição. Gráficos de fluxo de caixa e carteira a receber com acesso aos lançamentos que compõem os valores.
- Cobranças, contas a pagar e movimentações. Lançamentos, baixas integrais ou parciais, conferência, estorno com motivo e trilha de alterações.
- Clientes e empresas, atendimentos, catálogo de serviços, checklist de abertura, prazos e agenda.
- Relatórios de recebimentos, vencidos e posição de caixa.

As baixas registram valores em centavos e refletem pagamentos já realizados. O painel acompanha o caixa da SL e suas próprias cobranças e despesas.

## Dados fictícios e uso com a equipe

Para preencher um banco de demonstração vazio com empresas e lançamentos fictícios, rode `python -m backend.seed_demo` no ambiente Python do projeto. O comando requer Node.js e preserva bancos que já têm dados.

Para uma instalação compartilhada, sirva frontend e API na mesma origem, com HTTPS, defina `SL_SECURE_COOKIES=1` e use um `DATABASE_URL` próprio. Se um proxy termina o HTTPS, preserve o host público, configure a origem externa em `SL_TRUSTED_ORIGINS` e habilite o reconhecimento do protocolo apenas para o proxy confiável. Mantenha a configuração inicial pelo navegador desativada, e configure backups com restauração testada.
