// src/components/cajero/BotonVolverCajero.tsx
//
// INT4-146: "volver" explícito para las pantallas del cajero. Con el Stack no
// hay barra inferior ni pestañas a las que saltar, así que toda pantalla
// secundaria debe tener una salida visible. El comportamiento por defecto es
// router.back(); las pantallas con un flujo propio (confirmación de entrega)
// pueden pasar su propia acción.

import { useRouter } from 'expo-router';
import { StyleSheet, Text } from 'react-native';

import { Presionable } from '../Presionable';

interface Props {
  /** Texto del botón. Se puede ajustar para decir a dónde vuelve. */
  texto?: string;
  /** testID propio de la pantalla que lo usa. */
  testID?: string;
  /** Acción alternativa a router.back() (por ejemplo, volver al escáner). */
  onPress?: () => void;
  /** Estilo del texto cuando el botón está sobre la cámara. */
  sobreFondoOscuro?: boolean;
}

export default function BotonVolverCajero({
  texto = '← Volver',
  testID = 'cajero-volver',
  onPress,
  sobreFondoOscuro = false,
}: Props) {
  const router = useRouter();

  return (
    <Presionable
      style={styles.boton}
      hitSlop={12}
      testID={testID}
      onPress={onPress ?? (() => router.back())}
    >
      <Text style={[styles.texto, sobreFondoOscuro && styles.textoOscuro]}>{texto}</Text>
    </Presionable>
  );
}

const styles = StyleSheet.create({
  boton: {
    alignSelf: 'flex-start',
  },
  texto: {
    color: '#0052CC',
    fontSize: 14,
    fontWeight: '700',
  },
  textoOscuro: {
    color: '#FFFFFF',
    textShadowColor: '#00000066',
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 4,
  },
});
