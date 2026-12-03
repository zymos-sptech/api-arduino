// importa os bibliotecas necessários
const serialport = require("serialport");
const express = require("express");
const mysql = require("mysql2");

// importar funções de ajustes de medição
import { limitar, gerarVariacao } from './simulador_lm35.js'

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
      host: "10.236.48.49",
      user: "user_insert_zymos",
      password: "Zymos123!",
      database: "zymos",
      port: 3307,
    })
    .promise();

  // Ids dos lotes
  const idLote01 = 100;

  // id do sensore
  const sensor01 = 1;

  // id tanque
  const tanque01 = 1;

  // temperatura do lote
  let tempLote01 = 0;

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
      
      tempConvertida = limitar(tempConvertida, 0, 30)
      tempLote01 = gerarVariacao(tempConvertida, -2, 2)
      
      console.log("TempConvertida: ", tempConvertida)
      console.log("tempLote01: ", tempLote01)

      const getFaixaIdealLote01 = await getFaixaIdeal(sensor01);
      const tempMinLote01 = getFaixaIdealLote01[0]?.temperatura_min;
      const tempMaxLote01 = getFaixaIdealLote01[0]?.temperatura_max;

      // armazena os valores dos sensores nos arrays correspondentes
      valorestemperaturaAnalog.push({
        temperatura: tempLote01.toFixed(2),
        faixaIdealMin: tempMinLote01,
        faixaIdealMax: tempMaxLote01,
      });

      console.log(
        `\nLOTE01 | Temp: ${tempLote01.toFixed(2)}°C | Faixa Ideal: [${tempMinLote01}°C - ${tempMaxLote01}°C]`,
      );

      // insere os dados no banco de dados (se habilitado)
      if (HABILITAR_OPERACAO_INSERIR) {
        await enviarDadosBd(
          idLote01,
          tanque01,
          tempLote01.toFixed(2),
          getFaixaIdealLote01,
        );
        console.log(`Dados inseridos no banco com sucesso.`);
      }
    });

  // evento para lidar com erros na comunicação serial
  arduino.on("error", (mensagem) => {
    console.error(`Erro no Arduino (Mensagem: ${mensagem})`);
  });

  let idGeradoAlerta = null;

  async function enviarDadosBd(fk_lote, fk_tanque, temperatura, faixaIdeal) {
    let faixaMin = Number(faixaIdeal[0]?.temperatura_min);
    let faixaMax = Number(faixaIdeal[0]?.temperatura_max);
    let tipoAlertaId = 1;
    let descricao = "";

    // este insert irá inserir os dados na tabela "leitura_sensor"
    const [response] = await poolBancoDados.execute(
      "INSERT INTO leitura_sensor (fk_lote, fk_tanque, temperatura) VALUES (?, ?, ?)",
      [fk_lote, fk_tanque, temperatura],
    );
    let insertId = response.insertId;
    console.log(insertId, "insertId");
    if (Number(temperatura) < faixaMin) {
      if (idGeradoAlerta === null) {
        tipoAlertaId = 1;
        descricao = `A temperatura: ${temperatura} está abaixo do ideal ${faixaMin}`;
        idGeradoAlerta = await novoAlerta(insertId, tipoAlertaId, descricao);
        console.log(idGeradoAlerta, "variavel idGeradoAlerta");
      }
    } else if (Number(temperatura) > 25) {
      if (idGeradoAlerta === null) {
        tipoAlertaId = 2;
        descricao = `A temperatura: ${temperatura} está acima do ideal ${faixaMax}`;
        idGeradoAlerta = await novoAlerta(insertId, tipoAlertaId, descricao);
      }
    } else {
      if (idGeradoAlerta !== null) {
        await fecharAlerta(idGeradoAlerta);
        idGeradoAlerta = null;
      }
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
