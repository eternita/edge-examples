package com.example.shop;

import java.io.IOException;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

import org.springframework.stereotype.Component;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

/**
 * data/products.json (§3), in memory. A price changed by /admin/price lives until restart.
 *
 * {@link #query} is the "database": every route that reads the catalogue calls it exactly once,
 * whatever the number of products it reads, and it costs ORIGIN_DELAY_MS (§6.1).
 */
@Component
public class Catalogue {

	public static final class Product {
		public final int id;
		public final String category, name, color, material, weight, warranty, sku;
		public final int stock;
		volatile String price;

		Product(JsonNode p) {
			id = p.get("id").asInt();
			category = p.get("category").asText();
			name = p.get("name").asText();
			color = p.get("color").asText();
			stock = p.get("stock").asInt();
			price = p.get("price").asText();
			JsonNode s = p.get("specs");
			material = s.get("material").asText();
			weight = s.get("weight").asText();
			warranty = s.get("warranty").asText();
			sku = s.get("sku").asText();
		}

		public String price() {
			return price;
		}

		/** The product view (§3), what a card, a page and the grids render. */
		public Map<String, Object> view() {
			Map<String, Object> v = new LinkedHashMap<>();
			v.put("id", id);
			v.put("name", name);
			v.put("price", price);
			v.put("color", color);
			v.put("initials", initials(name));
			v.put("category", category);
			return v;
		}

		/** The first letter of each word, the first two, upper case: "Ridge Screwdriver Set" is "RS". */
		static String initials(String name) {
			StringBuilder sb = new StringBuilder();
			for (String w : name.trim().split("\\s+"))
				if (!w.isEmpty())
					sb.append(w.charAt(0));
			return sb.substring(0, Math.min(2, sb.length())).toUpperCase();
		}
	}

	private final List<Map<String, Object>> categories = new ArrayList<>();
	private final Map<Integer, Product> products = new LinkedHashMap<>();
	private final long delayMs;
	private final Stats stats;

	public Catalogue(ShopApplication.Settings settings, Stats stats, ObjectMapper json) throws IOException {
		this.delayMs = settings.delayMs();
		this.stats = stats;
		JsonNode root = json.readTree(settings.root().resolve("data/products.json").toFile());
		for (JsonNode c : root.get("categories"))
			categories.add(Map.of("slug", c.get("slug").asText(), "name", c.get("name").asText(), "color", c.get("color").asText()));
		for (JsonNode p : root.get("products"))
			products.put(p.get("id").asInt(), new Product(p));
	}

	/** One "database query" for any number of products, in the order asked; unknown ids are left out. */
	public List<Product> query(Collection<Integer> ids) {
		stats.query();
		sleep(delayMs);
		return ids.stream().map(products::get).filter(Objects::nonNull).toList();
	}

	public Map<Integer, Product> queryById(Collection<Integer> ids) {
		Map<Integer, Product> found = new LinkedHashMap<>();
		for (Product p : query(ids))
			found.put(p.id, p);
		return found;
	}

	/** Without a query: what the code knows without asking the database (does this id exist?). */
	public Product peek(int id) {
		return products.get(id);
	}

	public List<Map<String, Object>> categories() {
		return categories;
	}

	public String categoryName(String slug) {
		return categories.stream().filter(c -> c.get("slug").equals(slug)).map(c -> (String) c.get("name")).findFirst().orElse(null);
	}

	/** Every product, in file order, without a query: the ids a page lays out, not the data it shows. */
	public Collection<Product> all() {
		return products.values();
	}

	static void sleep(long ms) {
		if (0 >= ms)
			return;
		try {
			Thread.sleep(ms);
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
		}
	}
}
