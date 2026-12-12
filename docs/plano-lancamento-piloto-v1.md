# SIMPLICITY2TAKE FLEET — plano de lançamento da V1 interna

**Estado em 12/12/2026: NÃO AUTORIZADO PARA PRODUÇÃO.** Uma empresa, utilização interna e piloto restrito. Não incluir EV Parts, onboarding multiempresa, pagamentos automáticos ou Tesla.

## Evidência confirmada

Revisão de evidência anterior (10/12) `bf4fe60d46e4d4f75de68fc5cac8d2d3b5ac06ec`, PR #117 (não integrado).
Sete execuções GitHub concluídas com sucesso: [Supabase descartável](https://github.com/simplicity2take-ui/simplicity2take-fleet/actions/runs/48667776320), [turnos push](https://github.com/simplicity2take-ui/simplicity2take-fleet/actions/runs/48667776391), [regressões push](https://github.com/simplicity2take-ui/simplicity2take-fleet/actions/runs/48667776392), [Bolt](https://github.com/simplicity2take-ui/simplicity2take-fleet/actions/runs/48667786813), [turnos PR](https://github.com/simplicity2take-ui/simplicity2take-fleet/actions/runs/48667786836), [Uber](https://github.com/simplicity2take-ui/simplicity2take-fleet/actions/runs/48667786759) e [regressões PR](https://github.com/simplicity2take-ui/simplicity2take-fleet/actions/runs/48667786811). Revalidar o commit final; estas evidências não se transferem automaticamente para revisões posteriores.

Consulta de metadados (sem SQL, registos reais, segredos ou chamadas a fornecedores): projeto Fleet ativo, zero ramos Supabase de desenvolvimento, 34 migrações registadas, última `20261112010116 preserve_bolt_trip_history`. Nenhuma das 13 versões internas de 4–10/12 constantes do manifesto está registada com esse identificador. Os identificadores das migrações base no repositório também não coincidem integralmente com o historial alojado. Isto não prova a ausência dos objetos: reconciliar versões, catálogo, grants e conteúdo antes de escolher qualquer SQL. Não reaplicar em bloco.

Funções alojadas observadas: document-access v17, drive-upload v19, drive-import v15, drive-sync v16, driver-login v16, shift-review v1, bolt-sync v25, bolt-online-read v10, uber-report-import v24, cartrack-sync v11 e cartrack-history v5, entre outras. Todas constavam ativas. O número de versão não certifica equivalência com o código do PR. A consulta Vercel por Fleet não devolveu projeto; confirmar a origem de publicação por uma via autorizada. As permissões reais do Google Drive e a identidade efetiva da conta de serviço não foram confirmadas.

Atualização de evidência (12/12): revisão `9ad29cd79c450d06dc1c1fca4b27580265249cc2`, 397/397 regressões Node, 7/7 execuções bem-sucedidas: [Supabase descartável (Auth/Data API, criação e recuperação de acessos)](https://github.com/simplicity2take-ui/simplicity2take-fleet/actions/runs/49024203569), [regressões push](https://github.com/simplicity2take-ui/simplicity2take-fleet/actions/runs/49024203564), [turnos push](https://github.com/simplicity2take-ui/simplicity2take-fleet/actions/runs/49024203619), [Uber](https://github.com/simplicity2take-ui/simplicity2take-fleet/actions/runs/49024208140), [Bolt](https://github.com/simplicity2take-ui/simplicity2take-fleet/actions/runs/49024208107), [turnos PR](https://github.com/simplicity2take-ui/simplicity2take-fleet/actions/runs/49024208172), [regressões PR](https://github.com/simplicity2take-ui/simplicity2take-fleet/actions/runs/49024208088). O ensaio de acessos anterior usa um adaptador REST. A revisão `b9b98d57fceee551d02a75594c1cac1ee3041571` confirmou [Deno/SDK real + Auth/Data API dos acessos](https://github.com/simplicity2take-ui/simplicity2take-fleet/actions/runs/49025985846), [397 regressões e navegador](https://github.com/simplicity2take-ui/simplicity2take-fleet/actions/runs/49025990668), num total de cinco execuções aprovadas. A revisão `8af4b27a80e0734990c418830750a9dd08c95ab0` validou [o circuito documental HTTP Deno/SDK](https://github.com/simplicity2take-ui/simplicity2take-fleet/actions/runs/49026827853) (reprodução de dois POSTs, um conflito por ID e um ficheiro criado) e [401 regressões](https://github.com/simplicity2take-ui/simplicity2take-fleet/actions/runs/49026827836), sete execuções aprovadas. A nova reserva atómica de upload requer a migração antes do handler. Confirmar o commit que a introduz e os 21 gates de postflight. Não se confunde com o runtime Edge alojado e não substitui as validações externas nem a aprovação do gestor.

## Fase A — piloto offline do gestor (0 €; não alojado)

No checkout limpo do commit candidato, gerar o pacote com sete cenários em HTML e um índice:

```sh
node tools/build-internal-pilot-package.cjs /tmp/fleet-piloto-v1 "$(git rev-parse HEAD)"
```

O caminho deve ser novo. O pacote inclui SHA-256 e tamanho de cada página, commit de origem e indicador explícito de que não autoriza produção. Abrir o index.html localmente. O gerador remove a configuração de produção, usa dados sintéticos e bloqueia ligações externas por CSP. Não utilizar credenciais reais. **Não publicar a branch normal como preview piloto:** app.js e teste/app.js ainda têm o endpoint de produção incorporado, mesmo que o domínio de frontend seja diferente.

| Cenário | Critério de aceitação pelo gestor |
|---|---|
| Viaturas/motoristas | Criar/rever ficha, bloquear arquivo com turno, preservar histórico |
| QR e turnos | Identificar viatura, iniciar, reabrir, terminar, rejeitar duplicado |
| Documentos | Consultar ficheiro autorizado; terceiros e expirados não acessíveis |
| Conferência | Verificar dia, matrícula, Uber/Bolt e faltas assinaladas |
| Quilómetros | Cartrack prevalece; falha não vira estimativa; ficha apenas sem associação |
| Aquisição/venda | Valores e versões anteriores consultáveis |
| Manutenção | Regra e estado de referência compreensíveis |

Registar por cenário: data, commit, resultado (aprovado/falhou/não executado), observação sem dados reais. Não marcar a aceitação do gestor automaticamente.

## Fase B — validação externa e preparação (bloqueada até confirmação)

1. Confirmar entidade e ambiente isolado, custo zero ou autorização de custo. O runner gratuito continua a ser a referência sintética; não reutilizar projetos inativos.
2. Rever conteúdo da conta de serviço Drive e as permissões efetivas, incluindo herança e partilha pública. Testar apenas pasta e ficheiros fictícios autorizados; confirmar SHA-256 e recuperar após perda de resposta.
3. Confirmar o destino de hosting, a configuração Auth/Data API (schemas privados não expostos) e a correspondência de funções alojadas. Não copiar chaves para frontend ou logs.
4. Num ambiente isolado compatível, executar 55 verificações de catálogo, 19 verificações agregadas e 21 de postflight, conforme homologacao-v1-interna.md. Rever incompatibilidades uma a uma, sem corrigir dados automaticamente. O manifesto é ordem de referência sintética, não script universal de deploy.
5. Validar um backup e restauro integral (Auth real do ambiente de teste, permissões geridas, binários e perda do ambiente), preservar histórico; a prova atual usa uma segunda base no mesmo cluster descartável e não recupera Auth completo.
6. Confirmar Cartrack, Bolt e Uber com acessos autorizados e reconciliação de dados. Não ativar agendamentos, escrita Bolt nem recuperação administrativa automaticamente.

## Fase C — janela de piloto restrito após autorização explícita

- Identificar commit, instalação e plano de reversão aprovados, operador, janela, ambiente, responsável e no máximo um motorista participante inicialmente. Selecionar conta existente autorizada; não criar conta ou inferir credenciais.
- Antes de qualquer DDL, obter cópia de segurança/restauro verificado e plano de compatibilidade frontend/backend. Manter versão anterior disponível. Se existirem divergências de schema, parar. Não aplicar migrações não idempotentes já instaladas.
- Instalar e validar backend antes da alteração do frontend; depender de revisão específica em vez de executar todo o manifesto. Nunca iniciar a instalação com serviços de escrita ativos sem avaliar concorrência e plano de manutenção.
- Confirmar lista de acesso de turnos restrita, test_mode=true, autorização específica, e preservar histórico. O piloto não altera os QR impressos nem cria viagens artificiais.
- Gestor valida um ciclo completo de trabalho e reconcilia resultados. A expansão é uma decisão posterior, por pequenos grupos, após ausência de anomalias.

## Critérios de paragem e reversão

Parar por: acesso indevido, diferença de inventário sem explicação, duplicado, perda de histórico, quilómetros indevidos, incompatibilidade RPC/frontend, falha de backup ou custo não autorizado. Suspender novos turnos de piloto, permitir o encerramento seguro de turnos existentes, manter gates de sincronização desligados, conservar evidência e voltar à versão frontend compatível apenas após análise. Não apagar tabelas, históricos ou ficheiros para fazer rollback. Restauro de base é último recurso, exige autorização e avaliação de novas escritas.

**Decisão atual:** ensaio offline e CI autorizados; produção, expansão da lista de acesso, integrações reais e despesas não autorizadas. A Fase B e aceitação humana não foram concluídas.

### Nota de preparação de compatibilidade

A ponte candidata de atribuições em `supabase/sql/internal-assignment-compatibility.sql` e o gate do enum foram preparados para testes isolados. Rever catálogo e semântica das datas antes de propor instalação; a ponte não autoriza DDL alojado. Bolt API v2 já existe e deve ser preservada; não criar credenciais, alterar a empresa configurada nem ativar sincronização.
