// Edge Supply - the Java origin. Section numbers (§) are ../../SPEC.md's.
//
// A Spring Boot app like any other: controllers, an interceptor, a few beans. The markup is in
// ../../templates and the catalogue in ../../data, shared with every other origin language, so this
// app holds only what is per language: routing, the session and cart, and the response headers that
// tell Frontcache what to cache.
//
// It runs in both of Frontcache's application topologies. By default it is a plain origin on :8000
// and the published frontcache-server image sits in front of it (#2), as for every other language.
// Under the `filter` profile (FilterMode.java) Frontcache runs inside it as a servlet filter and the
// store is served on :9080 by the app itself (#1). Nothing else in the app changes between the two.
package com.example.shop;

import java.nio.file.Path;
import java.util.Arrays;
import java.util.List;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Bean;

@SpringBootApplication
public class ShopApplication {

	/** The origin's language, in render stamps and in /origin/stats (§2). */
	public static final String LANG = "java";

	/** Configuration (§2): environment variables, read once. PORT is server.port's (application.properties). */
	public record Settings(Path root, long delayMs, List<String> edgeUrls, String apiKey, boolean combine) {
	}

	@Bean
	Settings settings(@Value("${SHOP_ROOT:../..}") String root,
			@Value("${ORIGIN_DELAY_MS:150}") long delayMs,
			@Value("${EDGE_URLS:http://edge:9080}") String edgeUrls,
			@Value("${FC_API_KEY:CHANGE_ME}") String apiKey,
			@Value("${COMBINE:on}") String combine) {
		List<String> edges = Arrays.stream(edgeUrls.split(",")).map(String::trim).filter(s -> !s.isEmpty()).toList();
		return new Settings(Path.of(root).toAbsolutePath().normalize(), delayMs, edges, apiKey,
				!"off".equalsIgnoreCase(combine));
	}

	public static void main(String[] args) {
		SpringApplication.run(ShopApplication.class, args);
	}
}
