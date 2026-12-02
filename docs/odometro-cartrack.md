# Odómetro CarTrack na ficha da viatura

Na lista de veículos, o administrador pode abrir **Odómetro** junto à matrícula para ver a leitura e a hora em Lisboa. A ficha verifica as matrículas e os identificadores CarTrack presentes no registo sincronizado, nos dados da viatura e na observação que forneceu os quilómetros. Se dois deles identificarem viaturas diferentes, a ficha apresenta «Sem leitura de odómetro CarTrack». O registo original continua disponível para conferência.

O teste em `tests/vehicle-odometer.test.cjs` usa matrículas e dados fictícios. Cobre a troca de identificador com a mesma matrícula, matrículas incompatíveis, formatos equivalentes de matrícula e uma leitura válida de zero quilómetros.
