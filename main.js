// importa os bibliotecas necessários
const serialport = require("serialport");
const express = require("express");
const mysql = require("mysql2");

// importar funções de ajustes de medição
//import { limitar, gerarVariacao } from './simulador_lm35.js'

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

// constantes para configurações
const SERIAL_BAUD_RATE = 9600;
const SERVIDOR_PORTA = 3300;

// habilita ou desabilita a inserção de dados no banco de dados
const HABILITAR_OPERACAO_INSERIR = true;

// função para comunicação serial
const serial = async (valorestemperaturaAnalog) => {
  // conexão com o banco de dados MySQL
  const poolBancoDados = mysql
    .createPool({
      host: "10.18.33.77",
      user: "user_insert_zymos",
      password: "Zymos123!",
      database: "zymos",
      port: 3307,
    })
    .promise();

  // sensor 1 = real (Arduino); 2 e 3 = simulados a partir da leitura do Arduino
  const SENSORES = [
    { sensor: 1, lote: 100, tanque: 1, varMin: -6, varMax: 2 },
    { sensor: 2, lote: 101, tanque: 2, varMin: -5, varMax: 3 }, // use ids que existam no banco
    { sensor: 4, lote: 103, tanque: 4, varMin: -7, varMax: 1 }, // use ids que existam no banco
  ];

  // alerta aberto de cada sensor (id do sensor -> id do alerta)
  const alertasAbertos = {};

  // lista as portas seriais disponíveis e procura pelo Arduino
  const portas = await serialport.SerialPort.list();
  const portaArduino = portas.find(
    (porta) =>
      (porta.vendorId == 2341 && porta.productId == 43) ||
      (porta.manufacturer &&
        porta.manufacturer.toLowerCase().includes("arduino")),
  );

  if (!portaArduino) {
    const portasDetectadas = portas.map((p) => p.path).join(", ");
    throw new Error(
      `O Arduino não foi encontrado em nenhuma porta serial. Portas detectadas: ${portasDetectadas || "nenhuma"}`,
    );
  }

  // configura a porta serial com o baud rate especificado
  const arduino = new serialport.SerialPort({
    path: portaArduino.path,
    baudRate: SERIAL_BAUD_RATE,
  });

  // evento quando a porta serial é aberta
  arduino.on("open", () => {
    console.log(
      `A leitura do Arduino foi iniciada na porta ${portaArduino.path} utilizando Baud Rate de ${SERIAL_BAUD_RATE}`,
    );
  });

  // processa os dados recebidos do Arduino
  arduino
    .pipe(new serialport.ReadlineParser({ delimiter: "\r\n" }))
    .on("data", async (data) => {
      const dadosSensor = data.split(";");
      const tempConvertida = parseFloat(dadosSensor[1]);
      const base = limitar(tempConvertida, 0, 30);

      console.log("TempConvertida: ", tempConvertida);

      for (const s of SENSORES) {
        const temp = gerarVariacao(base, s.varMin, s.varMax);
        const faixa = await getFaixaIdeal(s.sensor);
        const tempMin = faixa[0]?.temperatura_min;
        const tempMax = faixa[0]?.temperatura_max;

        // armazena os valores dos sensores nos arrays correspondentes
        valorestemperaturaAnalog.push({
          sensor: s.sensor,
          temperatura: temp.toFixed(2),
          faixaIdealMin: tempMin,
          faixaIdealMax: tempMax,
        });

        console.log(
          `\nSENSOR ${s.sensor} | Temp: ${temp.toFixed(2)}°C | Faixa Ideal: [${tempMin}°C - ${tempMax}°C]`,
        );

        // insere os dados no banco de dados (se habilitado)
        if (HABILITAR_OPERACAO_INSERIR) {
          await enviarDadosBd(s.sensor, s.lote, s.tanque, temp.toFixed(2), faixa);
          console.log(`Sensor ${s.sensor}: dados inseridos no banco com sucesso.`);
        }
      }
    });

  // evento para lidar com erros na comunicação serial
  arduino.on("error", (mensagem) => {
    console.error(`Erro no Arduino (Mensagem: ${mensagem})`);
  });

  async function enviarDadosBd(idSensor, fk_lote, fk_tanque, temperatura, faixaIdeal) {
    let faixaMin = Number(faixaIdeal[0]?.temperatura_min);
    let faixaMax = Number(faixaIdeal[0]?.temperatura_max);
    let descricao = "";

    // este insert irá inserir os dados na tabela "leitura_sensor"
    const [response] = await poolBancoDados.execute(
      "INSERT INTO leitura_sensor (fk_lote, fk_tanque, temperatura) VALUES (?, ?, ?)",
      [fk_lote, fk_tanque, temperatura],
    );
    let insertId = response.insertId;
    console.log(insertId, "insertId");

    const alertaAberto = alertasAbertos[idSensor] ?? null;

    if (Number(temperatura) < faixaMin) {
      if (alertaAberto === null) {
        descricao = `A temperatura: ${temperatura} está abaixo do ideal ${faixaMin}`;
        alertasAbertos[idSensor] = await novoAlerta(insertId, 1, descricao);
      }
    } else if (Number(temperatura) > faixaMax) {
      if (alertaAberto === null) {
        descricao = `A temperatura: ${temperatura} está acima do ideal ${faixaMax}`;
        alertasAbertos[idSensor] = await novoAlerta(insertId, 2, descricao);
      }
    } else if (alertaAberto !== null) {
      await fecharAlerta(alertaAberto);
      alertasAbertos[idSensor] = null;
    }
    return response;
  }

  async function getFaixaIdeal(id_sensor) {
    const [response] = await poolBancoDados.execute(
      `SELECT
	l.id AS idLote,
	t.id AS idTanque,
	c.temperatura_min,
	c.temperatura_max
FROM sensor s
	INNER JOIN producao p
		ON p.fk_sensor = s.id
	INNER JOIN lote l
		ON l.id = p.fk_lote
	INNER JOIN tanque t
		ON t.id = p.fk_tanque
	INNER JOIN cerveja c
		ON c.id = l.fk_cerveja
WHERE s.id = ?
	AND l.fk_status_lote = 1
	AND p.dt_entrada <= NOW()
	AND (p.dt_saida IS NULL OR p.dt_saida >= NOW())
ORDER BY p.dt_entrada DESC LIMIT 1;`,
      [id_sensor],
    );
    return response;
  }

  async function novoAlerta(id_leitura, tipo_alerta, descricao) {
    const [response] = await poolBancoDados.execute(
      "INSERT INTO alerta (fk_leitura, fk_tipo_alerta, descricao) VALUES (?, ?, ?)",
      [id_leitura, tipo_alerta, descricao],
    );
    console.log(response.insertId, "idAlerta Inserido");
    return response.insertId;
  }

  async function fecharAlerta(id_alerta) {
    const [response] = await poolBancoDados.execute(
      "UPDATE alerta SET dt_resolucao = NOW(), fk_tipo_alerta = 2 WHERE id = ?",
      [id_alerta],
    );

    console.log(
      `Alerta ID ${id_alerta} fechado — temperatura voltou ao ideal.`,
    );
    return response;
  }
};

// função para criar e configurar o servidor web
const servidor = (valorestemperaturaAnalog) => {
  const app = express();

  // configurações de requisição e resposta
  app.use((request, response, next) => {
    response.header("Access-Control-Allow-Origin", "*");
    response.header(
      "Access-Control-Allow-Headers",
      "Origin, Content-Type, Accept",
    );
    next();
  });

  // inicia o servidor na porta especificada
  app.listen(SERVIDOR_PORTA, () => {
    console.log(`API executada com sucesso na porta ${SERVIDOR_PORTA}`);
  });

  // define os endpoints da API para cada tipo de sensor
  app.get("/sensores/temperatura", (_, response) => {
    return response.json(valorestemperaturaAnalog);
  });
};

// função principal assíncrona para iniciar a comunicação serial e o servidor web
(async () => {
  // arrays para armazenar os valores dos sensores
  const valorestemperaturaAnalog = [];

  // inicia a comunicação serial
  await serial(valorestemperaturaAnalog);

  // inicia o servidor web
  servidor(valorestemperaturaAnalog);
})();
