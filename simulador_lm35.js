function limitar(valor, min, max) {
    return Math.min(Math.max(valor, min), max)
}

function gerarAleatorio(min, max) {
    return Math.random() * (max - min) + min
}

function gerarVariacao(valor, min_variacao, max_variacao) {
    let r = gerarAleatorio(min_variacao, max_variacao)
    let res = valor + r
   
    return res
}

function simularAlerta(temperatura, fator, faixa_min, faixa_max) {
    let res = temperatura
    if (temperatura - fator < faixa_min ) {
        res += gerarAleatorio(-2,-1)
    } 
    if (temperatura + fator > faixa_max) {
        res += gerarAleatorio(1,2)
    }

    return res
}

export {
    limitar,
    gerarAleatorio,
    gerarVariacao,
    simularAlerta
}

