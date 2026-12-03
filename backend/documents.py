from os import getenv
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, StringConstraints, ValidationError

from .auth import PublicUser, get_current_user

router = APIRouter(prefix='/api/documents')
Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=256)]


class ContractIssuer(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)

    name: Text
    cnpj: Annotated[str, StringConstraints(strip_whitespace=True, pattern=r'^(?:[A-Z0-9]{12}[0-9]{2}|[A-Z0-9]{2}\.[A-Z0-9]{3}\.[A-Z0-9]{3}/[A-Z0-9]{4}-[0-9]{2})$')]
    address: Text
    representative: Text


@router.get('/contract-issuer', response_model=ContractIssuer)
def contract_issuer(user: Annotated[PublicUser, Depends(get_current_user)]) -> ContractIssuer:
    if user.role not in {'admin', 'operations'}:
        raise HTTPException(status_code=403, detail='Seu perfil não pode gerar contratos.')
    try:
        return ContractIssuer.model_validate_json(getenv('SL_CONTRACT_ISSUER', ''))
    except ValidationError:
        raise HTTPException(status_code=503, detail='Os dados da contratada precisam ser configurados no servidor.') from None
