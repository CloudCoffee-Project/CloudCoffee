package cl.cloudcoffee.auth_service.service;

import cl.cloudcoffee.auth_service.model.Rol;
import cl.cloudcoffee.auth_service.repository.UsuarioRepository;
import java.util.Optional;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class NotificationRecipientService {

    private final UsuarioRepository usuarios;

    public NotificationRecipientService(UsuarioRepository usuarios) {
        this.usuarios = usuarios;
    }

    @Transactional(readOnly = true)
    public Optional<String> emailClienteActivoVerificado(UUID usuarioId) {
        return usuarios.findById(usuarioId)
                .filter(usuario -> usuario.getRol() == Rol.CLIENTE
                        && usuario.isActivo()
                        && usuario.isVerificado()
                        && !usuario.isEliminado())
                .map(usuario -> usuario.getEmail());
    }
}
