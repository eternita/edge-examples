package com.example.shop;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalTime;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.HashMap;
import java.util.Map;
import java.util.regex.Pattern;
import java.util.stream.Stream;

import org.springframework.stereotype.Component;

import com.samskivert.mustache.Escapers;
import com.samskivert.mustache.Mustache;
import com.samskivert.mustache.Template;

/**
 * The shared Mustache templates (§3), compiled once at startup. {@code pages/<name>} and
 * {@code fragments/<name>} are rendered by the routes; {@code partials/<name>} is {@code {{> name}}}.
 */
@Component
public class Templates {

	private static final DateTimeFormatter STAMP = DateTimeFormatter.ofPattern("HH:mm:ss.SSS");

	private final Map<String, Template> compiled = new HashMap<>();

	public Templates(ShopApplication.Settings settings) throws IOException {
		Path dir = settings.root().resolve("templates");
		Mustache.Compiler compiler = Mustache.compiler()
				// The same escaping as the reference (mustache.js), so every language writes the same bytes.
				.withEscaper(Escapers.simple(new String[][] {
						{ "&", "&amp;" }, { "<", "&lt;" }, { ">", "&gt;" }, { "\"", "&quot;" },
						{ "'", "&#39;" }, { "/", "&#x2F;" }, { "`", "&#x60;" }, { "=", "&#x3D;" } }))
				// mustache.js semantics: a missing name renders empty, and "" is false in a section
				.defaultValue("")
				.emptyStringIsFalse(true)
				.withLoader(name -> Files.newBufferedReader(dir.resolve("partials").resolve(name + ".mustache"), StandardCharsets.UTF_8));
		for (String kind : new String[] { "pages", "fragments" })
			try (Stream<Path> files = Files.list(dir.resolve(kind))) {
				files.filter(f -> f.toString().endsWith(".mustache")).forEach(f -> {
					String name = f.getFileName().toString().replace(".mustache", "");
					try {
						compiled.put(kind + "/" + name, compiler.compile(standalonePartials(Files.readString(f))));
					} catch (IOException e) {
						throw new UncheckedIOException(e);
					}
				});
			}
	}

	/**
	 * A partial tag alone on its line takes the line's newline with it (the Mustache spec's "standalone"
	 * rule, which mustache.js follows and JMustache does not apply to partials). Without this every page
	 * would carry a blank line after {{> page-start}} that the other languages do not write.
	 */
	private static String standalonePartials(String template) {
		return STANDALONE_PARTIAL.matcher(template).replaceAll("$1");
	}

	private static final Pattern STANDALONE_PARTIAL = Pattern.compile("(?m)^(\\{\\{>\\s*[\\w-]+\\s*\\}\\})[ \\t]*\\r?\\n");

	/** The render stamp every view gets (§3): when, and by which language. */
	public static String rendered() {
		return LocalTime.now(ZoneOffset.UTC).format(STAMP) + " by " + ShopApplication.LANG;
	}

	public String render(String name, Map<String, Object> view) {
		Template template = compiled.get(name);
		if (null == template)
			throw new IllegalArgumentException("no template " + name);
		return template.execute(view);
	}
}
