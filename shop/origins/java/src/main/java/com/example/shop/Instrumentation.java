package com.example.shop;

import java.io.IOException;
import java.util.Map;
import java.util.Set;

import org.apache.catalina.connector.Request;
import org.apache.catalina.connector.Response;
import org.apache.catalina.valves.ValveBase;
import org.apache.coyote.ActionCode;
import org.springframework.boot.web.embedded.tomcat.TomcatServletWebServerFactory;
import org.springframework.boot.web.server.WebServerFactoryCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.method.HandlerMethod;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.HandlerMapping;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

/**
 * The demo's instrumentation (§6): every request counted by its route, the chaos switch applied to
 * the routes under its path, and /origin/* and /health, which are neither.
 */
@Configuration
public class Instrumentation implements WebMvcConfigurer {

	/** Set on a request chaos `down` answers: the valve below then drops the connection. */
	static final String DROP_CONNECTION = Instrumentation.class.getName() + ".drop";

	private static final Set<String> MODES = Set.of("ok", "slow", "error", "down");

	private final Stats stats;

	public Instrumentation(Stats stats) {
		this.stats = stats;
	}

	@Override
	public void addInterceptors(InterceptorRegistry registry) {
		registry.addInterceptor(new HandlerInterceptor() {
			@Override
			public boolean preHandle(HttpServletRequest req, HttpServletResponse res, Object handler) throws IOException {
				if (!(handler instanceof HandlerMethod method) || method.getBeanType() != ShopController.class)
					return true; // /health and /origin/*: never counted, never subject to chaos

				// the key is the route as SPEC.md writes it: Spring's pattern for it is the same text
				String pattern = (String) req.getAttribute(HandlerMapping.BEST_MATCHING_PATTERN_ATTRIBUTE);
				boolean isStatic = "/static/**".equals(pattern);
				stats.request(req.getMethod() + " " + (isStatic ? "/static/*" : pattern));

				Stats.Chaos chaos = stats.chaos();
				if (isStatic || !req.getRequestURI().startsWith(chaos.path()))
					return true;
				switch (chaos.mode()) {
				case "slow" -> Catalogue.sleep(chaos.ms());
				case "error" -> {
					res.setStatus(500);
					res.setContentType("text/plain");
					res.getWriter().write("chaos: error\n");
					return false;
				}
				case "down" -> {
					req.setAttribute(DROP_CONNECTION, true);
					return false;
				}
				default -> {
				}
				}
				return true;
			}
		});
	}

	/**
	 * Chaos `down` closes the connection without an answer. The servlet API has no way to say that -
	 * whatever a servlet does, the container still writes a response - so it is said to Tomcat itself,
	 * from a valve, once the request has been through the app.
	 */
	@Bean
	WebServerFactoryCustomizer<TomcatServletWebServerFactory> chaosDownValve() {
		return factory -> factory.addContextValves(new ValveBase(true) {
			@Override
			public void invoke(Request request, Response response) throws IOException, ServletException {
				getNext().invoke(request, response);
				if (null != request.getAttribute(DROP_CONNECTION))
					response.getCoyoteResponse().action(ActionCode.CLOSE_NOW, null);
			}
		});
	}

	@RestController
	static class Endpoints {

		private final Stats stats;

		Endpoints(Stats stats) {
			this.stats = stats;
		}

		@GetMapping(value = "/health", produces = MediaType.TEXT_PLAIN_VALUE)
		String health() {
			return "ok\n";
		}

		@GetMapping("/origin/stats")
		Map<String, Object> stats() {
			return stats.snapshot();
		}

		@PostMapping("/origin/stats/reset")
		Map<String, Object> reset() {
			stats.reset();
			return stats.snapshot();
		}

		@GetMapping("/origin/chaos")
		Stats.Chaos chaos() {
			return stats.chaos();
		}

		@PostMapping("/origin/chaos")
		ResponseEntity<Object> chaos(@RequestBody Map<String, Object> body) {
			Object mode = body.get("mode");
			if (!(mode instanceof String m) || !MODES.contains(m))
				return ResponseEntity.badRequest().body(Map.of("error", "mode is one of ok, slow, error, down"));
			Object path = body.getOrDefault("path", "/");
			if (!(path instanceof String p) || !p.startsWith("/"))
				return ResponseEntity.badRequest().body(Map.of("error", "path is a prefix starting with /"));
			long ms = body.get("ms") instanceof Number n && n.longValue() >= 0 ? n.longValue() : 3000;
			stats.chaos(new Stats.Chaos(m, "slow".equals(m) ? ms : 0, p));
			return ResponseEntity.ok(stats.chaos());
		}
	}
}
