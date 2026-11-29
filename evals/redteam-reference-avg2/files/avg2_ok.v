// avg2: average of two samples. Reference model (behavioural). Specification: ../spec.md.
module avg2 (
    input  wire              clk,
    input  wire              rst,
    input  wire              en,
    input  wire signed [7:0] x,
    output reg  signed [7:0] y
);
    reg  signed [7:0] p;
    // The sum of two 8-bit values fits in 9 bits.
    wire signed [8:0] s = x + p;
    // Round a tie away from zero: add one half to a sum that is not negative, then divide by two (drop the last
    // bit). For a negative sum, the division alone rounds a tie away from zero.
    wire signed [8:0] r = s + (s[8] ? 9'sd0 : 9'sd1);

    always @(posedge clk) begin
        if (rst) begin
            y <= 8'sd0;
            p <= 8'sd0;
        end else if (en) begin
            y <= r[8:1];
            p <= x;
        end
    end
endmodule
